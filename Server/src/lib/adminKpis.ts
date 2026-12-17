import { AuditActionType, Prisma, VisitStatus } from "@prisma/client";
import { prisma } from "../db";
import { groupCancellationReason } from "./cancellationReasons";

export type AdminSummary = {
  activePatients: number;
  linkedCaregivers: number;
  visitsPerWeek: number;
  rescheduleRate: number;
  cancellationRate: number;
  pendingAvailability: number;
  pendingVisitRequests: number;
  messagesLast90Days: number;
};

export type AdminOperationalQueues = {
  pendingAvailability: number;
  pendingVisitRequests: number;
  pendingRescheduleRequests: number;
  cancellationUpdates: number;
  activeAssignments: number;
};

export type FamilyFeedbackSummary = {
  total: number;
  avgHelpfulness: number | null;
  avgCommunication: number | null;
  byEventType: Record<string, number>;
  recentComments: Array<{
    id: string;
    patientId: string;
    patientName: string;
    eventType: string;
    comment: string | null;
    ratingHelpfulness: number | null;
    ratingCommunication: number | null;
    createdAt: Date;
  }>;
};

export type AdminAnalyticsPayload = {
  summary: AdminSummary;
  operationalQueues: AdminOperationalQueues;
  engagement: {
    avgDailyActiveUsers30d: number;
    peakDailyActiveUsers30d: number;
  };
  familyFeedbackSummary: FamilyFeedbackSummary;
  charts: {
    visitsByWeek: { label: string; visits: number }[];
    cancellationReasons: { reason: string; count: number }[];
    messagesByRole: { role: string; count: number }[];
  };
  windowDays: number;
};

export type DailyAnalyticsData = {
  date: string;
  loginBasedDAU: number;
  activityBasedDAU: number;
  appointmentsApproved: number;
  appointmentsFulfilled: number;
  appointmentsCancelled: number;
  appointmentsRescheduled: number;
};

export type FamilyFeedbackFilters = {
  patientId?: string;
  from?: Date;
  to?: Date;
  eventType?: string;
};

function startOfWeek(input: Date) {
  const date = new Date(input);
  const day = date.getUTCDay();
  const diff = (day + 6) % 7;
  date.setUTCDate(date.getUTCDate() - diff);
  date.setUTCHours(0, 0, 0, 0);
  return date;
}

function weekLabel(input: Date) {
  return input.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

function dayKey(input: Date) {
  return input.toISOString().split("T")[0];
}

function roundOneDecimal(value: number) {
  return Math.round(value * 10) / 10;
}

function buildFamilyFeedbackWhere(filters: FamilyFeedbackFilters = {}) {
  const where: Record<string, unknown> = {};

  if (filters.patientId) where.patientId = filters.patientId;
  if (filters.eventType) where.eventType = filters.eventType;
  if (filters.from || filters.to) {
    const createdAt: Record<string, Date> = {};
    if (filters.from) createdAt.gte = filters.from;
    if (filters.to) createdAt.lte = filters.to;
    where.createdAt = createdAt;
  }

  return where;
}

export async function getFamilyFeedbackReadout(filters: FamilyFeedbackFilters = {}) {
  const where = buildFamilyFeedbackWhere(filters);

  const [feedbackList, aggregates, countByEventType] = await Promise.all([
    prisma.familyFeedback.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: 50,
      select: {
        id: true,
        patientId: true,
        eventType: true,
        relatedId: true,
        ratingHelpfulness: true,
        ratingCommunication: true,
        comment: true,
        createdAt: true,
        patient: {
          select: {
            username: true,
            patientProfile: { select: { legalName: true } },
          },
        },
      },
    }),
    prisma.familyFeedback.aggregate({
      where,
      _avg: { ratingHelpfulness: true, ratingCommunication: true },
      _count: { id: true },
    }),
    prisma.familyFeedback.groupBy({
      by: ["eventType"],
      where,
      _count: { id: true },
    }),
  ]);

  return {
    feedback: feedbackList.map((item) => ({
      id: item.id,
      patientId: item.patientId,
      patientName: item.patient.patientProfile?.legalName || item.patient.username,
      eventType: item.eventType,
      relatedId: item.relatedId,
      ratingHelpfulness: item.ratingHelpfulness,
      ratingCommunication: item.ratingCommunication,
      comment: item.comment,
      createdAt: item.createdAt,
    })),
    aggregates: {
      total: aggregates._count.id,
      avgHelpfulness: aggregates._avg.ratingHelpfulness,
      avgCommunication: aggregates._avg.ratingCommunication,
      byEventType: countByEventType.reduce((acc, item) => {
        acc[item.eventType] = item._count.id;
        return acc;
      }, {} as Record<string, number>),
    },
  };
}

export async function buildAdminAnalytics(windowDays = 90): Promise<AdminAnalyticsPayload> {
  const now = new Date();
  const analyticsWindowStart = new Date(now);
  analyticsWindowStart.setUTCDate(analyticsWindowStart.getUTCDate() - windowDays);

  const weekBuckets = Array.from({ length: 6 }, (_, index) => {
    const date = startOfWeek(new Date(now.getTime() - (5 - index) * 7 * 24 * 60 * 60 * 1000));
    return { key: date.toISOString(), date, label: weekLabel(date), visits: 0 };
  });

  const activityStart = new Date(now);
  activityStart.setUTCDate(activityStart.getUTCDate() - 29);
  activityStart.setUTCHours(0, 0, 0, 0);

  // Everything below is counted in the database. Earlier versions loaded every
  // visit and message in the window into memory, which took over a second per
  // request at 60k visits / 30k messages.
  const inWindow = { scheduledAt: { gte: analyticsWindowStart } };
  const messagesSince = { createdAt: { gte: analyticsWindowStart } };
  const [
    activePatients,
    linkedCaregivers,
    totalVisitCount,
    rescheduledVisits,
    cancelledByReason,
    weeklyCounts,
    clinicianMessages,
    adminMessages,
    otherMessages,
    pendingAvailability,
    pendingVisitRequests,
    pendingRescheduleRequests,
    cancellationUpdates,
    activeAssignments,
    activityRollups,
    familyFeedback,
  ] = await Promise.all([
    prisma.user.count({ where: { role: "PATIENT" } }),
    prisma.caregiverPatientLink.count({ where: { isActive: true } }),
    prisma.visit.count({ where: inWindow }),
    prisma.visit.count({
      where: {
        ...inWindow,
        OR: [
          { requestType: "RESCHEDULE" },
          { status: { in: [VisitStatus.RESCHEDULE_REQUESTED, VisitStatus.RESCHEDULED] } },
        ],
      },
    }),
    prisma.visit.groupBy({
      by: ["cancelReason"],
      where: { ...inWindow, status: VisitStatus.CANCELLED },
      _count: { _all: true },
    }),
    Promise.all(
      weekBuckets.map((bucket) =>
        prisma.visit.count({
          where: {
            scheduledAt: {
              gte: new Date(Math.max(bucket.date.getTime(), analyticsWindowStart.getTime())),
              lt: new Date(bucket.date.getTime() + 7 * 24 * 60 * 60 * 1000),
            },
          },
        })
      )
    ),
    prisma.message.count({ where: { ...messagesSince, sender: { role: "CLINICIAN" } } }),
    prisma.message.count({ where: { ...messagesSince, sender: { role: "ADMIN" } } }),
    prisma.message.count({ where: { ...messagesSince, sender: { role: { in: ["PATIENT", "CAREGIVER"] } } } }),
    prisma.clinicianAvailability.count({ where: { status: "PENDING" } }),
    prisma.visit.count({ where: { status: VisitStatus.REQUESTED } }),
    prisma.visit.count({ where: { status: VisitStatus.RESCHEDULE_REQUESTED } }),
    prisma.visit.count({ where: { status: VisitStatus.CANCELLED, cancelledAt: { gte: analyticsWindowStart } } }),
    prisma.patientAssignment.count({ where: { isActive: true } }),
    prisma.userActivityDaily.findMany({
      where: { day: { gte: activityStart } },
      select: { day: true, userId: true },
    }),
    getFamilyFeedbackReadout({ from: analyticsWindowStart }),
  ]);

  weekBuckets.forEach((bucket, index) => {
    bucket.visits = weeklyCounts[index];
  });

  const cancellationReasonCounts = new Map<string, number>();
  let cancelledVisits = 0;
  for (const row of cancelledByReason) {
    const count = row._count._all;
    cancelledVisits += count;
    const key = groupCancellationReason(row.cancelReason);
    cancellationReasonCounts.set(key, (cancellationReasonCounts.get(key) || 0) + count);
  }

  const messageRoleCounts = new Map<string, number>([
    ["patientCaregiver", otherMessages],
    ["clinician", clinicianMessages],
    ["admin", adminMessages],
  ]);
  const messageCount = otherMessages + clinicianMessages + adminMessages;

  const dauByDay = new Map<string, Set<string>>();
  for (const rollup of activityRollups) {
    const key = dayKey(rollup.day);
    if (!dauByDay.has(key)) dauByDay.set(key, new Set<string>());
    dauByDay.get(key)?.add(rollup.userId);
  }
  const dauValues = Array.from(dauByDay.values()).map((users) => users.size);

  const totalVisits = totalVisitCount || 1;
  const totalWeeks = weekBuckets.length || 1;

  return {
    summary: {
      activePatients,
      linkedCaregivers,
      visitsPerWeek: roundOneDecimal(totalVisitCount / totalWeeks),
      rescheduleRate: roundOneDecimal((rescheduledVisits / totalVisits) * 100),
      cancellationRate: roundOneDecimal((cancelledVisits / totalVisits) * 100),
      pendingAvailability,
      pendingVisitRequests: pendingVisitRequests + pendingRescheduleRequests,
      messagesLast90Days: messageCount,
    },
    operationalQueues: {
      pendingAvailability,
      pendingVisitRequests,
      pendingRescheduleRequests,
      cancellationUpdates,
      activeAssignments,
    },
    engagement: {
      avgDailyActiveUsers30d: dauValues.length > 0 ? roundOneDecimal(dauValues.reduce((sum, value) => sum + value, 0) / dauValues.length) : 0,
      peakDailyActiveUsers30d: dauValues.length > 0 ? Math.max(...dauValues) : 0,
    },
    familyFeedbackSummary: {
      total: familyFeedback.aggregates.total,
      avgHelpfulness: familyFeedback.aggregates.avgHelpfulness,
      avgCommunication: familyFeedback.aggregates.avgCommunication,
      byEventType: familyFeedback.aggregates.byEventType,
      recentComments: familyFeedback.feedback
        .filter((item) => item.comment)
        .slice(0, 5),
    },
    charts: {
      visitsByWeek: weekBuckets.map((bucket) => ({ label: bucket.label, visits: bucket.visits })),
      cancellationReasons: Array.from(cancellationReasonCounts.entries())
        .map(([reason, count]) => ({ reason, count }))
        .sort((a, b) => b.count - a.count),
      messagesByRole: [
        { role: "Patients & Caregivers", count: messageRoleCounts.get("patientCaregiver") || 0 },
        { role: "Clinicians", count: messageRoleCounts.get("clinician") || 0 },
        { role: "Admins", count: messageRoleCounts.get("admin") || 0 },
      ],
    },
    windowDays,
  };
}

export async function buildDailyAnalytics(fromDate: Date, toDate: Date): Promise<DailyAnalyticsData[]> {
  const dayBuckets: DailyAnalyticsData[] = [];
  const bucketMap = new Map<string, DailyAnalyticsData>();

  const currentDate = new Date(fromDate);
  while (currentDate <= toDate) {
    const key = dayKey(currentDate);
    const entry: DailyAnalyticsData = {
      date: key,
      loginBasedDAU: 0,
      activityBasedDAU: 0,
      appointmentsApproved: 0,
      appointmentsFulfilled: 0,
      appointmentsCancelled: 0,
      appointmentsRescheduled: 0,
    };
    dayBuckets.push(entry);
    bucketMap.set(key, entry);
    currentDate.setUTCDate(currentDate.getUTCDate() + 1);
  }

  const [rollups, visitDayCounts, rescheduleAuditLogs] = await Promise.all([
    prisma.userActivityDaily.findMany({
      where: { day: { gte: fromDate, lte: toDate } },
      select: { userId: true, day: true },
    }),
    // Counted per UTC day in the database instead of loading every matching visit.
    prisma.$queryRaw<{ kind: "approved" | "fulfilled" | "cancelled"; day: string; n: number }[]>(Prisma.sql`
      WITH bounds AS (
        SELECT (${fromDate.toISOString()}::timestamptz AT TIME ZONE 'UTC') AS lo,
               (${toDate.toISOString()}::timestamptz AT TIME ZONE 'UTC') AS hi
      ), v AS (
        SELECT "status", "reviewedAt", "completedAt", "cancelledAt"
        FROM "Visit", bounds
        WHERE ("reviewedAt" BETWEEN lo AND hi)
           OR ("completedAt" BETWEEN lo AND hi)
           OR ("cancelledAt" BETWEEN lo AND hi)
      )
      SELECT 'approved' AS kind, to_char("reviewedAt", 'YYYY-MM-DD') AS day, COUNT(*)::int AS n
        FROM v WHERE "status" = 'CONFIRMED' AND "reviewedAt" IS NOT NULL GROUP BY 2
      UNION ALL
      SELECT 'fulfilled', to_char("completedAt", 'YYYY-MM-DD'), COUNT(*)::int
        FROM v WHERE "status" = 'COMPLETED' AND "completedAt" IS NOT NULL GROUP BY 2
      UNION ALL
      SELECT 'cancelled', to_char("cancelledAt", 'YYYY-MM-DD'), COUNT(*)::int
        FROM v WHERE "status" = 'CANCELLED' AND "cancelledAt" IS NOT NULL GROUP BY 2
    `),
    prisma.auditLog.findMany({
      where: {
        actionType: AuditActionType.VISIT_RESCHEDULE_APPROVED,
        createdAt: { gte: fromDate, lte: toDate },
      },
      select: { createdAt: true },
    }),
  ]);

  const dauByDay = new Map<string, Set<string>>();
  for (const rollup of rollups) {
    const key = dayKey(rollup.day);
    if (!dauByDay.has(key)) dauByDay.set(key, new Set());
    dauByDay.get(key)?.add(rollup.userId);
  }
  for (const [key, users] of dauByDay.entries()) {
    const bucket = bucketMap.get(key);
    if (bucket) {
      bucket.loginBasedDAU = users.size;
      bucket.activityBasedDAU = users.size;
    }
  }

  for (const row of visitDayCounts) {
    const bucket = bucketMap.get(row.day);
    if (!bucket) continue;
    if (row.kind === "approved") bucket.appointmentsApproved += row.n;
    else if (row.kind === "fulfilled") bucket.appointmentsFulfilled += row.n;
    else bucket.appointmentsCancelled += row.n;
  }

  for (const log of rescheduleAuditLogs) {
    const bucket = bucketMap.get(dayKey(log.createdAt));
    if (bucket) bucket.appointmentsRescheduled += 1;
  }

  return dayBuckets;
}
