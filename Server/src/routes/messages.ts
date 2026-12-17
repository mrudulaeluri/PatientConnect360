// Messaging routes.
//
// messagesRouter      -> /api/simple-messages  Patient, caregiver, clinician and admin
//                        messaging. Every send/reply checks the care relationship
//                        (patient<->assigned clinician, caregiver<->clinicians of linked
//                        patients) and every read checks conversation participation.
// adminMessagesRouter -> /api/messages         Admin-only message moderation (mark read/
//                        unread, delete) plus the legacy conversation endpoints.
import { Router, Request, Response } from "express";
import { prisma } from "../db";
import { AuditActionType } from "@prisma/client";
import { logAuditEvent } from "../lib/audit";
import { recordDailyActivity } from "../lib/activityRollup";
import { getAuthUser } from "../lib/authToken";
import { requireRole } from "../middleware/requireRole";
import { sendDbError } from "../lib/prismaErrors";

function getCurrentUser(req: Request): { uid: string; role: string } | null {
  const user = getAuthUser(req);
  return user ? { uid: user.id, role: user.role } : null;
}

// ═══════════════════════════════════════════════════════════════════════════
// /api/simple-messages
// ═══════════════════════════════════════════════════════════════════════════
const router = Router();

async function getCaregiverLinkedPatientIds(caregiverId: string): Promise<string[]> {
  const links = await (prisma as any).caregiverPatientLink.findMany({
    where: { caregiverId, isActive: true },
    select: { patientId: true },
  });
  return links.map((l: any) => String(l.patientId));
}

async function getCaregiverAllowedClinicianIds(caregiverId: string): Promise<string[]> {
  const patientIds = await getCaregiverLinkedPatientIds(caregiverId);
  if (!patientIds.length) return [];

  const assignments = await (prisma as any).patientAssignment.findMany({
    where: {
      patientId: { in: patientIds },
      isActive: true,
    },
    select: { clinicianId: true },
  });

  const uniqueIds: string[] = [];
  for (const assignment of assignments as any[]) {
    const id = String(assignment.clinicianId);
    if (!uniqueIds.includes(id)) uniqueIds.push(id);
  }
  return uniqueIds;
}


// GET /api/simple-messages/assigned-clinicians
// Get all clinicians assigned to the current patient (or caregiver-linked patients)
router.get("/assigned-clinicians", async (req: Request, res: Response) => {
  try {
    const user = getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    let patientIds: string[] = [];
    if (user.role === "PATIENT") {
      patientIds = [user.uid];
    } else if (user.role === "CAREGIVER") {
      patientIds = await getCaregiverLinkedPatientIds(user.uid);
    } else {
      return res.status(403).json({ error: "Only patients and caregivers can access this endpoint" });
    }

    if (!patientIds.length) {
      return res.json({ clinicians: [] });
    }

    const assignments = await (prisma as any).patientAssignment.findMany({
      where: {
        patientId: { in: patientIds },
        isActive: true,
      },
      include: {
        clinician: {
          select: {
            id: true,
            username: true,
            email: true,
            clinicianProfile: { select: { specialization: true } },
          },
        },
      },
    });

    const clinicianMap = new Map<string, any>();
    assignments.forEach((a: any) => {
      clinicianMap.set(a.clinician.id, {
        id: a.clinician.id,
        username: a.clinician.username,
        email: a.clinician.email,
        specialization: a.clinician.clinicianProfile?.specialization ?? null,
      });
    });
    const clinicians = Array.from(clinicianMap.values());

    res.json({ clinicians });
  } catch (error) {
    console.error("Error fetching assigned clinicians:", error);
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/simple-messages/assigned-patients
// Clinician: list active assigned patients they can message
router.get("/assigned-patients", async (req: Request, res: Response) => {
  try {
    const user = getCurrentUser(req);
    if (!user) return res.status(401).json({ error: "Unauthorized" });
    if (user.role !== "CLINICIAN") return res.status(403).json({ error: "Only clinicians can access this endpoint" });

    const assignments = await (prisma as any).patientAssignment.findMany({
      where: { clinicianId: user.uid, isActive: true },
      include: {
        patient: { select: { id: true, username: true, email: true } },
      },
    });

    // Fetch patient profiles separately for reliability across Prisma relation edge cases
    const patientIds = assignments.map((a: any) => a.patient.id);
    const profiles = patientIds.length
      ? await (prisma as any).patientProfile.findMany({
          where: { userId: { in: patientIds } },
          select: {
            userId: true,
            legalName: true,
            dateOfBirth: true,
            phoneNumber: true,
            homeAddress: true,
            apartmentSuite: true,
            insuranceProvider: true,
            insurancePolicyNumber: true,
            preferredPharmacyName: true,
            pharmacyAddress: true,
            pharmacyPhoneNumber: true,
            createdAt: true,
          },
        })
      : [];

    const profileByUserId = new Map<string, any>();
    profiles.forEach((profile: any) => profileByUserId.set(profile.userId, profile));

    const patients = assignments.map((a: any) => ({
      id: a.patient.id,
      username: a.patient.username,
      email: a.patient.email,
      profile: profileByUserId.get(a.patient.id) || null,
    }));

    res.json({ patients });
  } catch (error) {
    console.error("Error fetching assigned patients:", error);
    res.status(500).json({ error: "Server error" });
  }
});


// POST /api/simple-messages/send
// Send a simple message from patient to clinician
// Body: { recipientId, subject, body }
router.post("/send", async (req: Request, res: Response) => {
  try {
    const user = getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const { recipientId, subject, body } = req.body;

    if (!recipientId || !subject || !body) {
      return res.status(400).json({ error: "recipientId, subject, and body are required" });
    }

    // Validate assignment/link in either direction
    if (user.role === "PATIENT") {
      const assignment = await (prisma as any).patientAssignment.findFirst({
        where: {
          patientId: user.uid,
          clinicianId: recipientId,
          isActive: true,
        },
      });

      if (!assignment) {
        return res.status(403).json({ error: "You can only message clinicians assigned to you" });
      }
    } else if (user.role === "CLINICIAN") {
      const assignment = await (prisma as any).patientAssignment.findFirst({
        where: {
          clinicianId: user.uid,
          patientId: recipientId,
          isActive: true,
        },
      });
      if (!assignment) {
        return res.status(403).json({ error: "You can only message patients assigned to you" });
      }
    } else if (user.role === "CAREGIVER") {
      const allowedClinicianIds = await getCaregiverAllowedClinicianIds(user.uid);
      if (!allowedClinicianIds.includes(recipientId)) {
        return res.status(403).json({ error: "You can only message clinicians linked to your patient(s)" });
      }
    }

    // Get or create conversation between these two users
    // Only conversations that include both users (not every conversation the sender has).
    const conversations = await (prisma as any).conversation.findMany({
      where: {
        AND: [
          { participants: { some: { userId: user.uid } } },
          { participants: { some: { userId: recipientId } } },
        ],
      },
      include: {
        participants: true,
      },
    });


    // Find conversation that has exactly these two participants
    let conversation = conversations.find((conv: any) => {
      const participantIds = conv.participants.map((p: any) => p.userId).sort();
      const targetIds = [user.uid, recipientId].sort();
      return participantIds.length === 2 &&
        participantIds[0] === targetIds[0] &&
        participantIds[1] === targetIds[1];
    });


    // If no conversation exists, create one
    if (!conversation) {
      conversation = await (prisma as any).conversation.create({
        data: {
          subject,
          participants: {
            create: [
              { userId: user.uid },
              { userId: recipientId },
            ],
          },
        },
        include: {
          participants: true,
        },
      });
      
      // Log audit event for conversation creation
      await logAuditEvent({
        actorId: user.uid,
        actorRole: user.role as any,
        actionType: AuditActionType.CONVERSATION_CREATED,
        targetType: "Conversation",
        targetId: conversation.id,
        description: `User ${user.uid} created conversation with ${recipientId}`,
        metadata: { recipientId, subject },
      });
    }

    // Create the message
    const message = await (prisma as any).message.create({
      data: {
        conversationId: conversation.id,
        senderId: user.uid,
        content: `**Subject:** ${subject}\n\n${body}`,
      },
      include: {
        sender: {
          select: {
            id: true,
            username: true,
            email: true,
          },
        },
      },
    });

    
    // Log audit event for message sent
    await logAuditEvent({
      actorId: user.uid,
      actorRole: user.role as any,
      actionType: AuditActionType.MESSAGE_SENT,
      targetType: "Message",
      targetId: message.id,
      description: `User sent message in conversation ${conversation.id}`,
      metadata: {
        conversationId: conversation.id,
        recipientId,
        messageLength: body.length,
      },
    });
    recordDailyActivity(user.uid).catch(() => {});

    // Update conversation timestamp
    await (prisma as any).conversation.update({
      where: { id: conversation.id },
      data: { updatedAt: new Date() },
    });

    // Increment unread count for recipient
    const updateResult = await (prisma as any).conversationParticipant.updateMany({
      where: {
        conversationId: conversation.id,
        userId: recipientId,
      },
      data: {
        unreadCount: {
          increment: 1,
        },
      },
    });

    res.json({
      success: true,
      message: "Message sent successfully",
      data: message
    });
  } catch (error) {
    console.error("Error sending message:", error);
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/simple-messages/inbox
// Get all messages for the current user (patient or clinician)
router.get("/inbox", async (req: Request, res: Response) => {
  try {
    const user = getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    // Helper to parse our stored content ("**Subject:** <subject>\n\n<body>")
    function parseSubjectAndBody(content: string): { subject: string; body: string } {
      try {
        const marker = "**Subject:**";
        if (content?.startsWith(marker)) {
          const afterMarker = content.slice(marker.length).trimStart();
          const [subjectLine, ...rest] = afterMarker.split(/\n\n/);
          const subject = subjectLine?.trim() || "No subject";
          const body = rest.join("\n\n").trim();
          return { subject, body };
        }
        return { subject: "No subject", body: content };
      } catch {
        return { subject: "No subject", body: content };
      }
    }

    if (user.role === "CLINICIAN") {
      // For clinicians, return one item per received message (not deduped by conversation)
      const receivedMessages = await (prisma as any).message.findMany({
        where: {
          senderId: { not: user.uid },
          conversation: {
            participants: { some: { userId: user.uid } },
          },
        },
        orderBy: { createdAt: "desc" },
        include: {
          sender: { select: { id: true, username: true, email: true } },
          conversation: {
            include: {
              participants: true,
            },
          },
        },
      });

      // Compute unread per message based on lastReadAt
      const formatted = receivedMessages.map((m: any) => {
        const myParticipant = m.conversation.participants.find((p: any) => p.userId === user.uid);
        const { subject, body } = parseSubjectAndBody(m.content || "");
        return {
          id: m.id, // message id
          conversationId: m.conversationId,
          subject: subject || m.conversation.subject || "No subject",
          from: m.sender?.username || "Unknown",
          fromEmail: m.sender?.email,
          preview: (body || m.content || "").substring(0, 100),
          time: m.createdAt,
          unread: !m.isRead && m.senderId !== user.uid,
        };
      });

      return res.json({ conversations: formatted });
    } else {
      // Patients: one item per received message (not deduped), newest first
      const receivedMessages = await (prisma as any).message.findMany({
        where: {
          senderId: { not: user.uid },
          conversation: {
            participants: { some: { userId: user.uid } },
          },
        },
        orderBy: { createdAt: "desc" },
        include: {
          sender: { select: { id: true, username: true, email: true } },
          conversation: {
            include: {
              participants: true,
            },
          },
        },
      });

      if (receivedMessages.length > 0) {
      }

      const formatted = receivedMessages.map((m: any) => {
        const myParticipant = m.conversation.participants.find((p: any) => p.userId === user.uid);
        const { subject, body } = parseSubjectAndBody(m.content || "");
        return {
          id: m.id, // message id
          conversationId: m.conversationId,
          subject: subject || m.conversation.subject || "No subject",
          from: m.sender?.username || "Unknown",
          fromEmail: m.sender?.email,
          preview: (body || m.content || "").substring(0, 100),
          time: m.createdAt,
          unread: !m.isRead && m.senderId !== user.uid,
        };
      });

      return res.json({ conversations: formatted });
    }
  } catch (error) {
    console.error("Error fetching inbox:", error);
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/simple-messages/sent
// Get conversations where the current user has sent messages (Sent items)
router.get("/sent", async (req: Request, res: Response) => {
  try {
    const user = getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    // Find messages sent by the user, include conversation and latest message
    const myMessages = await (prisma as any).message.findMany({
      where: {
        senderId: user.uid,
      },
      orderBy: { createdAt: "desc" },
      include: {
        conversation: {
          include: {
            participants: {
              include: {
                user: {
                  select: { id: true, username: true, email: true, role: true },
                },
              },
            },
          },
        },
      },
    });

    // Helper to extract subject/body text from our stored content pattern
    function parseSubjectAndBody(content: string): { subject: string; body: string } {
      try {
        // Pattern: **Subject:** <subject>\n\n<body>
        const marker = "**Subject:**";
        if (content.startsWith(marker)) {
          const afterMarker = content.slice(marker.length).trimStart();
          const [subjectLine, ...rest] = afterMarker.split(/\n\n/);
          const subject = subjectLine?.trim() || "No subject";
          const body = rest.join("\n\n").trim();
          return { subject, body };
        }
        return { subject: "No subject", body: content };
      } catch {
        return { subject: "No subject", body: content };
      }
    }

    // Build a flat list: one item per message the user sent
    const formatted = myMessages.map((m: any) => {
      const conv = m.conversation;
      const otherParticipant = conv?.participants?.find((p: any) => p.userId !== user.uid);
      const { subject, body } = parseSubjectAndBody(m.content || "");
      return {
        id: m.id, // message id
        conversationId: m.conversationId,
        subject: subject || conv?.subject || "No subject",
        to: otherParticipant?.user?.username || "Unknown",
        toEmail: otherParticipant?.user?.email,
        preview: (body || m.content || "").substring(0, 100),
        time: m.createdAt,
      };
    });

    res.json({ conversations: formatted });
  } catch (error) {
    console.error("Error fetching sent items:", error);
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/simple-messages/conversation/:id
// Get full conversation with all messages
router.get("/conversation/:id", async (req: Request, res: Response) => {
  try {
    const user = getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const { id } = req.params;

    // Verify user is a participant
    const participant = await (prisma as any).conversationParticipant.findFirst({
      where: {
        conversationId: id,
        userId: user.uid,
      },
    });

    if (!participant) {
      return res.status(403).json({ error: "Access denied" });
    }

    const conversation = await (prisma as any).conversation.findUnique({
      where: { id },
      include: {
        participants: {
          include: {
            user: {
              select: {
                id: true,
                username: true,
                email: true,
                role: true,
              },
            },
          },
        },
        messages: {
          orderBy: { createdAt: "asc" },
          include: {
            sender: {
              select: {
                id: true,
                username: true,
                email: true,
              },
            },
          },
        },
      },
    });

    // Don't automatically mark all messages as read - let frontend handle individual message reads
    // Just update lastReadAt timestamp
    await (prisma as any).conversationParticipant.updateMany({
      where: {
        conversationId: id,
        userId: user.uid,
      },
      data: {
        lastReadAt: new Date(),
      },
    });

    res.json({ conversation });
  } catch (error) {
    console.error("Error fetching conversation:", error);
    res.status(500).json({ error: "Server error" });
  }
});

// POST /api/simple-messages/conversation/:id/reply
// Reply within an existing conversation (any participant)
router.post("/conversation/:id/reply", async (req: Request, res: Response) => {
  try {
    const user = getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const { id } = req.params;
    const { body } = req.body;
    if (!body) {
      return res.status(400).json({ error: "body is required" });
    }

    // Verify participant
    const participant = await (prisma as any).conversationParticipant.findFirst({
      where: { conversationId: id, userId: user.uid },
    });
    if (!participant) {
      return res.status(403).json({ error: "Access denied" });
    }

    // Get conversation to fetch subject & other participants
    const conversation = await (prisma as any).conversation.findUnique({
      where: { id },
      include: {
        participants: true,
      },
    });
    if (!conversation) {
      return res.status(404).json({ error: "Conversation not found" });
    }

    // Create message with same subject pattern
    const content = `**Subject:** ${conversation.subject || "No subject"}\n\n${body}`;
    const message = await (prisma as any).message.create({
      data: {
        conversationId: id,
        senderId: user.uid,
        content,
      },
      include: {
        sender: { select: { id: true, username: true, email: true } },
      },
    });
    
    // Log audit event for message sent (reply)
    const otherParticipants = conversation.participants
      .filter((p: any) => p.userId !== user.uid)
      .map((p: any) => p.userId);
    
    await logAuditEvent({
      actorId: user.uid,
      actorRole: user.role as any,
      actionType: AuditActionType.MESSAGE_SENT,
      targetType: "Message",
      targetId: message.id,
      description: `User replied in conversation ${id}`,
      metadata: {
        conversationId: id,
        recipientIds: otherParticipants,
        messageLength: body.length,
        isReply: true,
      },
    });

    // Update conversation timestamp
    await (prisma as any).conversation.update({
      where: { id },
      data: { updatedAt: new Date() },
    });

    // Increment unread for all other participants
    const updateResult = await (prisma as any).conversationParticipant.updateMany({
      where: {
        conversationId: id,
        userId: { not: user.uid },
      },
      data: { unreadCount: { increment: 1 } },
    });

    res.json({ success: true, message: "Reply sent", data: message });
  } catch (error) {
    console.error("Error sending reply:", error);
    res.status(500).json({ error: "Server error" });
  }
});

// POST /api/simple-messages/mark-read
// Mark specific messages as read and update unread count
router.post("/mark-read", async (req: Request, res: Response) => {
  try {
    const user = getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const { messageIds, conversationId } = req.body;
    if (!messageIds || !Array.isArray(messageIds) || messageIds.length === 0) {
      return res.status(400).json({ error: "messageIds array is required" });
    }


    // Verify user is participant in conversation
    if (conversationId) {
      const participant = await (prisma as any).conversationParticipant.findFirst({
        where: { conversationId, userId: user.uid },
      });
      if (!participant) {
        return res.status(403).json({ error: "Access denied" });
      }
    }

    // Mark messages as read (only messages not sent by current user)
    const updateResult = await (prisma as any).message.updateMany({
      where: {
        id: { in: messageIds },
        // Only messages in conversations the caller participates in.
        conversation: { participants: { some: { userId: user.uid } } },
        ...(conversationId ? { conversationId } : {}),
        senderId: { not: user.uid }, // Don't mark own messages as read
        isRead: false, // Only update unread messages
      },
      data: {
        isRead: true,
      },
    });


    // Update unread count for this user by decrementing by the number of messages marked as read
    if (conversationId && updateResult.count > 0) {
      await (prisma as any).conversationParticipant.updateMany({
        where: {
          conversationId,
          userId: user.uid,
        },
        data: {
          unreadCount: { decrement: updateResult.count },
          lastReadAt: new Date(),
        },
      });
    }

    res.json({
      success: true,
      markedAsRead: updateResult.count,
      message: `Marked ${updateResult.count} messages as read`
    });
  } catch (error) {
    console.error("Error marking messages as read:", error);
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/simple-messages/notifications
// Get notification summary for current user - shows individual unread messages
router.get("/notifications", async (req: Request, res: Response) => {
  try {
    const user = getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ error: "Unauthorized" });
    }


    // Get all unread messages for this user (messages sent by others, not read yet)
    const unreadMessages = await (prisma as any).message.findMany({
      where: {
        isRead: false,
        senderId: { not: user.uid }, // Messages not sent by current user
        conversation: {
          participants: {
            some: { userId: user.uid } // User is participant in conversation
          }
        }
      },
      include: {
        sender: {
          select: {
            id: true,
            username: true,
            role: true,
          },
        },
        conversation: {
          select: {
            id: true,
            subject: true,
          }
        }
      },
      orderBy: { createdAt: "desc" },
    });


    const notifications = unreadMessages.map((message: any) => ({
      messageId: message.id,
      conversationId: message.conversation.id,
      subject: message.conversation.subject || "No Subject",
      senderName: message.sender.username,
      senderRole: message.sender.role,
      content: message.content.length > 100 ? message.content.substring(0, 100) + "..." : message.content,
      createdAt: message.createdAt,
    }));

    const totalUnread = notifications.length;


    res.json({
      notifications,
      totalUnread
    });
  } catch (error) {
    console.error("Error fetching notifications:", error);
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/simple-messages/conversations
// List conversations for the current user with star status and optional filters.
// Query params: starred=true, filter=clinician|admin|family
router.get("/conversations", async (req: Request, res: Response) => {
  try {
    const user = getCurrentUser(req);
    if (!user) return res.status(401).json({ error: "Unauthorized" });

    const starredOnly = req.query.starred === "true";
    const roleFilter = req.query.filter as string | undefined;

    const participations = await (prisma as any).conversationParticipant.findMany({
      where: { userId: user.uid },
      select: { conversationId: true, unreadCount: true },
    });

    if (!participations.length) return res.json({ conversations: [] });

    const conversationIds = participations.map((p: any) => p.conversationId);
    const unreadMap = new Map(participations.map((p: any) => [p.conversationId, p.unreadCount]));

    const stars = await (prisma as any).conversationStar.findMany({
      where: { userId: user.uid, conversationId: { in: conversationIds } },
      select: { conversationId: true },
    });
    const starredIds = new Set(stars.map((s: any) => s.conversationId));

    let filteredIds = starredOnly
      ? conversationIds.filter((id: string) => starredIds.has(id))
      : conversationIds;

    if (roleFilter) {
      const roleMap: Record<string, string> = {
        clinician: "CLINICIAN",
        admin: "ADMIN",
        family: "CAREGIVER",
      };
      const targetRole = roleMap[roleFilter.toLowerCase()];
      if (targetRole) {
        const matchingParticipants = await (prisma as any).conversationParticipant.findMany({
          where: {
            conversationId: { in: filteredIds },
            user: { role: targetRole },
            userId: { not: user.uid },
          },
          select: { conversationId: true },
        });
        const matchingIds = new Set(matchingParticipants.map((p: any) => p.conversationId));
        filteredIds = filteredIds.filter((id: string) => matchingIds.has(id));
      }
    }

    if (!filteredIds.length) return res.json({ conversations: [] });

    const conversations = await (prisma as any).conversation.findMany({
      where: { id: { in: filteredIds } },
      include: {
        participants: {
          include: {
            user: { select: { id: true, username: true, role: true } },
          },
        },
        messages: {
          orderBy: { createdAt: "desc" },
          take: 1,
          select: {
            id: true,
            content: true,
            createdAt: true,
            sender: { select: { username: true } },
          },
        },
      },
      orderBy: { updatedAt: "desc" },
    });

    const result = conversations.map((conv: any) => ({
      id: conv.id,
      subject: conv.subject,
      updatedAt: conv.updatedAt,
      isStarred: starredIds.has(conv.id),
      unreadCount: unreadMap.get(conv.id) || 0,
      participants: conv.participants
        .filter((p: any) => p.userId !== user.uid)
        .map((p: any) => ({
          id: p.user.id,
          username: p.user.username,
          role: p.user.role,
        })),
      lastMessage: conv.messages[0]
        ? {
            id: conv.messages[0].id,
            preview: conv.messages[0].content.slice(0, 100),
            senderName: conv.messages[0].sender.username,
            createdAt: conv.messages[0].createdAt,
          }
        : null,
    }));

    res.json({ conversations: result });
  } catch (error) {
    console.error("Error fetching conversations:", error);
    res.status(500).json({ error: "Server error" });
  }
});

// POST /api/simple-messages/conversations/:id/star
router.post("/conversations/:id/star", async (req: Request, res: Response) => {
  try {
    const user = getCurrentUser(req);
    if (!user) return res.status(401).json({ error: "Unauthorized" });

    const conversationId = req.params.id;
    const participant = await (prisma as any).conversationParticipant.findFirst({
      where: { conversationId, userId: user.uid },
    });
    if (!participant) return res.status(403).json({ error: "Not a participant in this conversation" });

    await (prisma as any).conversationStar.upsert({
      where: { conversationId_userId: { conversationId, userId: user.uid } },
      update: {},
      create: { conversationId, userId: user.uid },
    });

    res.json({ starred: true });
  } catch (error) {
    console.error("Error starring conversation:", error);
    res.status(500).json({ error: "Server error" });
  }
});

// DELETE /api/simple-messages/conversations/:id/star
router.delete("/conversations/:id/star", async (req: Request, res: Response) => {
  try {
    const user = getCurrentUser(req);
    if (!user) return res.status(401).json({ error: "Unauthorized" });

    const conversationId = req.params.id;
    await (prisma as any).conversationStar.deleteMany({
      where: { conversationId, userId: user.uid },
    });

    res.json({ starred: false });
  } catch (error) {
    console.error("Error unstarring conversation:", error);
    res.status(500).json({ error: "Server error" });
  }
});

export const messagesRouter = router;

// ═══════════════════════════════════════════════════════════════════════════
// /api/messages (admin only)
// ═══════════════════════════════════════════════════════════════════════════
export const adminMessagesRouter = Router();
adminMessagesRouter.use(requireRole("ADMIN"));

// GET /api/messages/conversations
// Get all conversations for the current user
adminMessagesRouter.get("/conversations", async (req: Request, res: Response) => {
  try {
    const user = getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const conversations = await prisma.conversationParticipant.findMany({
      where: { userId: user.uid },
      include: {
        conversation: {
          include: {
            participants: {
              include: {
                user: {
                  select: {
                    id: true,
                    username: true,
                    role: true,
                    clinicianProfile: {
                      select: {
                        specialization: true,
                      },
                    },
                  },
                },
              },
            },
            messages: {
              orderBy: { createdAt: "desc" },
              take: 1,
              include: {
                sender: {
                  select: {
                    id: true,
                    username: true,
                  },
                },
              },
            },
          },
        },
      },
      orderBy: { conversation: { updatedAt: "desc" } },
    });

    res.json({ conversations });
  } catch (error) {
    console.error("Error fetching conversations:", error);
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/messages/conversation/:id
// Get a specific conversation with all messages
adminMessagesRouter.get("/conversation/:id", async (req: Request, res: Response) => {
  try {
    const user = getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const { id } = req.params;

    // Verify user is a participant
    const participant = await prisma.conversationParticipant.findUnique({
      where: {
        conversationId_userId: {
          conversationId: id,
          userId: user.uid,
        },
      },
    });

    if (!participant) {
      return res.status(403).json({ error: "Access denied" });
    }

    const conversation = await prisma.conversation.findUnique({
      where: { id },
      include: {
        participants: {
          include: {
            user: {
              select: {
                id: true,
                username: true,
                role: true,
                clinicianProfile: {
                  select: {
                    specialization: true,
                  },
                },
              },
            },
          },
        },
        messages: {
          orderBy: { createdAt: "asc" },
          include: {
            sender: {
              select: {
                id: true,
                username: true,
                role: true,
              },
            },
          },
        },
      },
    });

    // Mark messages as read
    await prisma.conversationParticipant.update({
      where: {
        conversationId_userId: {
          conversationId: id,
          userId: user.uid,
        },
      },
      data: {
        unreadCount: 0,
        lastReadAt: new Date(),
      },
    });

    res.json({ conversation });
  } catch (error) {
    console.error("Error fetching conversation:", error);
    res.status(500).json({ error: "Server error" });
  }
});

// POST /api/messages/conversation
// Create a new conversation
// Body: { recipientId, subject?, initialMessage }
adminMessagesRouter.post("/conversation", async (req: Request, res: Response) => {
  try {
    const user = getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const { recipientId, subject, initialMessage } = req.body;

    if (!recipientId || !initialMessage) {
      return res.status(400).json({ error: "Recipient and initial message are required" });
    }

    // If patient, verify they can only message assigned clinicians
    if (user.role === "PATIENT") {
      const assignment = await prisma.patientAssignment.findFirst({
        where: {
          patientId: user.uid,
          clinicianId: recipientId,
          isActive: true,
        },
      });

      if (!assignment) {
        return res.status(403).json({ error: "You can only message clinicians assigned to you" });
      }
    }

    // Create conversation
    const conversation = await prisma.conversation.create({
      data: {
        subject,
        participants: {
          create: [
            { userId: user.uid },
            { userId: recipientId },
          ],
        },
        messages: {
          create: {
            senderId: user.uid,
            content: initialMessage,
          },
        },
      },
      include: {
        participants: {
          include: {
            user: {
              select: {
                id: true,
                username: true,
                role: true,
              },
            },
          },
        },
        messages: {
          include: {
            sender: {
              select: {
                id: true,
                username: true,
                role: true,
              },
            },
          },
        },
      },
    });

    // Increment unread count for recipient
    try {
      await prisma.conversationParticipant.update({
        where: {
          conversationId_userId: {
            conversationId: conversation.id,
            userId: recipientId,
          },
        },
        data: {
          unreadCount: { increment: 1 },
        },
      });
    } catch (error) {
      console.error("Failed to increment unread count for new conversation:", error);
      // Continue anyway, the conversation was created successfully
    }

    res.json({ conversation });
  } catch (error) {
    console.error("Error creating conversation:", error);
    res.status(500).json({ error: "Server error" });
  }
});

// POST /api/messages/conversation/:id/message
// Send a message in an existing conversation
// Body: { content, attachmentUrl?, attachmentName? }
adminMessagesRouter.post("/conversation/:id/message", async (req: Request, res: Response) => {
  try {
    const user = getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const { id } = req.params;
    const { content, attachmentUrl, attachmentName } = req.body;

    if (!content) {
      return res.status(400).json({ error: "Message content is required" });
    }

    // Verify user is a participant
    const participant = await prisma.conversationParticipant.findUnique({
      where: {
        conversationId_userId: {
          conversationId: id,
          userId: user.uid,
        },
      },
    });

    if (!participant) {
      return res.status(403).json({ error: "Access denied" });
    }

    // Create message
    const message = await prisma.message.create({
      data: {
        conversationId: id,
        senderId: user.uid,
        content,
        attachmentUrl,
        attachmentName,
      },
      include: {
        sender: {
          select: {
            id: true,
            username: true,
            role: true,
          },
        },
      },
    });

    // Update conversation timestamp
    await prisma.conversation.update({
      where: { id },
      data: { updatedAt: new Date() },
    });

    // Increment unread count for all other participants
    const otherParticipants = await prisma.conversationParticipant.findMany({
      where: {
        conversationId: id,
        userId: { not: user.uid },
      },
    });

    for (const p of otherParticipants) {
      try {
        await prisma.conversationParticipant.update({
          where: { id: p.id },
          data: {
            unreadCount: { increment: 1 },
          },
        });
      } catch (error) {
        console.error("Failed to increment unread count for participant", p.userId, ":", error);
        // Continue with other participants
      }
    }

    res.json({ message });
  } catch (error) {
    console.error("Error sending message:", error);
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/messages/unread-count
// Get total unread message count for current user
adminMessagesRouter.get("/unread-count", async (req: Request, res: Response) => {
  try {
    const user = getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const participants = await prisma.conversationParticipant.findMany({
      where: { userId: user.uid },
      select: { unreadCount: true },
    });

    const totalUnread = participants.reduce((sum: number, p: any) => sum + p.unreadCount, 0);

    res.json({ unreadCount: totalUnread });
  } catch (error) {
    console.error("Error fetching unread count:", error);
    res.status(500).json({ error: "Server error" });
  }
});

// GET /api/messages/notifications
// Get notification summary for current user
adminMessagesRouter.get("/notifications", async (req: Request, res: Response) => {
  try {
    const user = getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const participants = await prisma.conversationParticipant.findMany({
      where: { 
        userId: user.uid,
        unreadCount: { gt: 0 }
      },
      include: {
        conversation: {
          include: {
            participants: {
              where: { userId: { not: user.uid } },
              include: {
                user: {
                  select: {
                    id: true,
                    username: true,
                    role: true,
                  },
                },
              },
            },
            messages: {
              orderBy: { createdAt: "desc" },
              take: 1,
              include: {
                sender: {
                  select: {
                    id: true,
                    username: true,
                    role: true,
                  },
                },
              },
            },
          },
        },
      },
      orderBy: {
        conversation: {
          updatedAt: "desc",
        },
      },
    });

    const notifications = participants.map((participant: any) => {
      // Find the other participant (not the current user)
      const otherParticipant = participant.conversation.participants.find(
        (p: any) => p.userId !== user.uid
      );
      const lastMessage = participant.conversation.messages[0];
      
      return {
        conversationId: participant.conversation.id,
        subject: participant.conversation.subject,
        unreadCount: participant.unreadCount,
        senderName: otherParticipant?.user.username || "Unknown User",
        lastMessageTime: lastMessage?.createdAt || participant.conversation.updatedAt,
      };
    });

    const totalUnread = participants.reduce((sum: number, p: any) => sum + p.unreadCount, 0);

    res.json({ 
      notifications,
      totalUnread
    });
  } catch (error) {
    console.error("Error fetching notifications:", error);
    res.status(500).json({ error: "Server error" });
  }
});

// PUT /api/messages/:id/read
// Mark a specific message as read (admin action)
adminMessagesRouter.put("/:id/read", async (req: Request, res: Response) => {
  try {
    const user = getCurrentUser(req);
    if (!user || user.role !== "ADMIN") {
      return res.status(403).json({ error: "Admin access required" });
    }

    const messageId = req.params.id;
    
    await prisma.message.update({
      where: { id: messageId },
      data: { isRead: true }
    });

    res.json({ success: true, message: "Message marked as read" });
  } catch (error) {
    sendDbError(res, error, "Admin marking message as read", "Message not found");
  }
});

// PUT /api/messages/:id/unread
// Mark a specific message as unread (admin action)
adminMessagesRouter.put("/:id/unread", async (req: Request, res: Response) => {
  try {
    const user = getCurrentUser(req);
    if (!user || user.role !== "ADMIN") {
      return res.status(403).json({ error: "Admin access required" });
    }

    const messageId = req.params.id;
    
    await prisma.message.update({
      where: { id: messageId },
      data: { isRead: false }
    });

    res.json({ success: true, message: "Message marked as unread" });
  } catch (error) {
    sendDbError(res, error, "Admin marking message as unread", "Message not found");
  }
});

// DELETE /api/messages/:id
// Delete a specific message (admin action)
adminMessagesRouter.delete("/:id", async (req: Request, res: Response) => {
  try {
    const user = getCurrentUser(req);
    if (!user || user.role !== "ADMIN") {
      return res.status(403).json({ error: "Admin access required" });
    }

    const messageId = req.params.id;
    
    await prisma.message.delete({
      where: { id: messageId }
    });

    res.json({ success: true, message: "Message deleted successfully" });
  } catch (error) {
    sendDbError(res, error, "Admin deleting message", "Message not found");
  }
});

// POST /api/messages/send
// Send a new message (enhanced for admin broadcast)
adminMessagesRouter.post("/send", async (req: Request, res: Response) => {
  try {
    
    const user = getCurrentUser(req);
    
    if (!user) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const { to, subject, content, priority = "normal", conversationId } = req.body;

    if (!to || !content) {
      return res.status(400).json({ error: "Missing required fields" });
    }

    let targetConversationId = conversationId;

    if (targetConversationId) {
      const participant = await prisma.conversationParticipant.findFirst({
        where: { conversationId: targetConversationId, userId: user.uid },
        select: { id: true },
      });
      if (!participant) return res.status(403).json({ error: "Access denied" });
    }

    // If no conversation ID provided, create or find existing conversation
    if (!targetConversationId) {
      // Find existing conversation between users
      const existingConversation = await prisma.conversation.findFirst({
        where: {
          participants: {
            every: {
              userId: { in: [user.uid, to] }
            }
          }
        }
      });

      if (existingConversation) {
        targetConversationId = existingConversation.id;
      } else {
        // Create new conversation
        const newConversation = await prisma.conversation.create({
          data: {
            participants: {
              create: [
                { userId: user.uid, unreadCount: 0 },
                { userId: to, unreadCount: 0 }
              ]
            }
          }
        });
        targetConversationId = newConversation.id;
      }
    }

    // Create the message
    const newMessage = await prisma.message.create({
      data: {
        conversationId: targetConversationId,
        senderId: user.uid,
        content: content,
        isRead: false,
      },
      include: {
        sender: {
          select: {
            id: true,
            username: true,
            role: true,
          },
        },
        conversation: {
          include: {
            participants: {
              include: {
                user: {
                  select: {
                    id: true,
                    username: true,
                    role: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    res.json({ 
      success: true, 
      message: "Message sent successfully",
      data: newMessage 
    });
  } catch (error) {
    console.error("Error sending message:", error);
    res.status(500).json({ error: "Server error" });
  }
});
