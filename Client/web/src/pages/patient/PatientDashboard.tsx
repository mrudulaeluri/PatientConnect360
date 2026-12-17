import { useState, useEffect, useCallback } from "react";
import {
  Activity,
  AlertTriangle,
  Bell,
  CheckCircle2,
  CalendarDays,
  Clock3,
  Dumbbell,
  FileText,
  LayoutDashboard,
  MessageSquare,
  Pill,
  UserRound,
  Users,
} from "lucide-react";
import { useRefetchOnIntervalAndFocus } from "../../hooks/useRefetchOnIntervalAndFocus";
import { useAuth } from "../../auth/AuthContext";
import { useFeedback } from "../../contexts/FeedbackContext";
import { api } from "../../lib/axios";
import NotificationBell from "../../components/NotificationBell";
import NotificationCenter from "../../components/notifications/NotificationCenter";
import DashboardShell from "../../components/dashboard/DashboardShell";
import type { DashboardNavItem } from "../../components/dashboard/DashboardSidebar";
import { datetimeLocalInTimeZoneToIso, zonedDateTimeToIso } from "../../utils/datetime";
import "./PatientDashboard.css";
import PatientHEPTab from "./PatientHEPTab";
import { PatientCareRecordsPanel } from "../../components/healthRecords/PatientCareRecordsPanel";
import { PrivacyConsentPanel } from "../../components/healthRecords/PrivacyConsentPanel";
import MessageCenter from "../../components/messages/MessageCenter";
import {
  getVisits,
  updateVisitStatus,
  createVisitRequest,
  submitRescheduleRequest,
  formatVisitDateTime,
  visitTypeLabel,
  clinicianAvatar,
  type ApiVisit,
  type VisitType,
} from "../../api/visits";
import { VisitStructuredSummaryPanel } from "../../components/visits/VisitStructuredSummaryPanel";
import {
  getMedications,
  medicationCardClass,
  daysUntilRefill,
  type ApiMedication,
} from "../../api/medications";
import {
  getLatestVitals,
  vitalTypeLabel,
  vitalTrendClass,
  formatVitalValue,
  type ApiVital,
  type VitalType,
} from "../../api/vitals";
import {
  type CarePlanItemProgressStatus,
} from "../../api/carePlans";
import {
  getRecordsOverview,
  type RecordsOverviewResponse,
} from "../../api/recordsOverview";
import {
  getMyAvailability,
  formatAvailabilityDate,
  type ApiAvailability,
} from "../../api/availability";
import {
  createInvitation,
  getInvitations,
  revokeInvitation,
  getCaregiverLinks,
  removeCaregiverLink,
  updateCaregiverLink,
  invitationStatusClass,
  formatExpiryCountdown,
  caregiverDisplayName,
  type ApiInvitation,
  type ApiCaregiverLink,
} from "../../api/caregiverInvitations";

import ScheduleCalendar from "../../components/schedule/ScheduleCalendar";
import { getSchedule } from "../../api/schedule";
import type { ScheduleEvent } from "../../components/schedule/scheduleTypes";
declare global {
  interface Window {
    refreshNotifications?: () => void;
  }
}

type AssignedClinicianApiRow = {
  id: string;
  username: string;
  specialization?: string | null;
};

type HepAssignmentSummary = { status?: string };

function axiosResponseErrorMessage(err: unknown): string | undefined {
  if (typeof err !== "object" || err === null || !("response" in err)) return undefined;
  const response = (err as { response?: { data?: unknown } }).response;
  const data = response?.data;
  if (typeof data !== "object" || data === null || !("error" in data)) return undefined;
  const errorVal = (data as { error?: unknown }).error;
  return typeof errorVal === "string" ? errorVal : undefined;
}

function latestCarePlanItemStatus(
  item: { progress: Array<{ patientId: string; status: string; updatedAt: string }> },
  patientId: string
): CarePlanItemProgressStatus {
  return (item.progress
    .filter((p) => p.patientId === patientId)
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())[0]?.status ??
    "NOT_STARTED") as CarePlanItemProgressStatus;
}

function carePlanItemPercent(status: CarePlanItemProgressStatus): number {
  if (status === "COMPLETED") return 100;
  if (status === "IN_PROGRESS") return 50;
  return 0;
}

type PatientTabMeta = {
  title: string;
  code: string;
  summary: string;
  focus: string;
};

const PATIENT_TAB_META: Record<string, PatientTabMeta> = {
  overview: { title: "Personal care overview", code: "PT-01", summary: "Keep your next steps, care-team movement, and current health priorities in one calm, premium surface.", focus: "Daily confidence" },
  visits: { title: "Visit timeline", code: "PT-02", summary: "Track upcoming home-health visits, confirmations, and changes without losing context.", focus: "Visit clarity" },
  medications: { title: "Medication guidance", code: "PT-03", summary: "See refill pressure, current medications, and support details in a cleaner treatment lane.", focus: "Medication support" },
  health: { title: "Health signal", code: "PT-04", summary: "Follow recovery signals, vitals, and current therapy context in a calmer command surface.", focus: "Recovery pulse" },
  records: { title: "Care plan and records", code: "PT-05", summary: "Move through care plans, privacy choices, and records with more clarity and less friction.", focus: "Trusted records" },
  messages: { title: "Care conversations", code: "PT-06", summary: "Stay connected to your care team through a messaging space that feels immediate and reassuring.", focus: "Direct connection" },
  family: { title: "Family access", code: "PT-07", summary: "Manage caregivers and shared visibility from a surface designed to feel calm and deliberate.", focus: "Shared support" },
  exercises: { title: "Exercises and tasks", code: "PT-08", summary: "See assigned exercises and home tasks in a more guided, completion-focused lane.", focus: "Daily progress" },
  notifications: { title: "Notifications", code: "PT-09", summary: "Keep reminders and care updates readable, timely, and less overwhelming.", focus: "Signal flow" },
};

function transitionPatientTab(apply: () => void) {
  const doc = document as Document & {
    startViewTransition?: (callback: () => void) => { finished: Promise<void> } | void;
  };

  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || !doc.startViewTransition) {
    apply();
    return;
  }

  doc.startViewTransition(() => {
    apply();
    window.scrollTo({ top: 0, behavior: "auto" });
  });
}

export default function PatientDashboard() {
  const [activeTab, setActiveTab] = useState("overview");
  const [pendingConversation, setPendingConversation] = useState<{ convId: string; messageId?: string } | null>(null);
  const [privacyConsentRequired, setPrivacyConsentRequired] = useState(false);
  const { user, logout } = useAuth();
  const activeMeta = PATIENT_TAB_META[activeTab] ?? PATIENT_TAB_META.overview;

  const handleLogout = async () => {
    await logout();
    window.location.href = "/";
  };

  const openTab = (tab: string) => {
    if (privacyConsentRequired && tab !== "records") return;
    transitionPatientTab(() => setActiveTab(tab));
  };

  const navItems: DashboardNavItem<string>[] = [
    { id: "overview", label: "Overview", icon: LayoutDashboard },
    { id: "visits", label: "Visits", icon: CalendarDays },
    { id: "medications", label: "Medications", icon: Pill },
    { id: "health", label: "Health", icon: Activity },
    { id: "records", label: "Records", icon: FileText },
    { id: "messages", label: "Messages", icon: MessageSquare },
    { id: "family", label: "Family", icon: Users },
    { id: "exercises", label: "Exercises & Tasks", shortLabel: "Exercises", icon: Dumbbell },
    { id: "notifications", label: "Notifications", icon: Bell },
  ];

  const handleSidebarSelect = (tab: string) => {
    if (tab === "exercises") {
      transitionPatientTab(() => setActiveTab(tab));
      return;
    }
    openTab(tab);
  };

  return (
    <DashboardShell
      accentColor="#6E5B9A"
      activeItemId={activeTab}
      className="patient-dashboard"
      navItems={navItems}
      onLogout={handleLogout}
      onSelectItem={handleSidebarSelect}
      roleLabel="Patient"
      shellId="patient"
      userBadge="Patient"
      userName={user?.username || user?.email || "Patient"}
      utilitySlot={
        <NotificationBell
          onMessageClick={(_view, conversationId, messageId) => {
            transitionPatientTab(() => setActiveTab("messages"));
            if (conversationId) {
              setPendingConversation({ convId: conversationId, messageId });
            }
          }}
        />
      }
    >
      <main className="patient-main patient-command-rail" data-patient-tab={activeTab}>
        <section className="patient-command-hero">
          <div className="patient-command-copy">
            <span className="patient-command-kicker">Care command</span>
            <div className="patient-command-title-row">
              <h2 className="patient-command-title">{activeMeta.title}</h2>
              <span className="patient-command-code">{activeMeta.code}</span>
            </div>
            <p className="patient-command-summary">{activeMeta.summary}</p>
          </div>
          <div className="patient-command-pulse" aria-hidden="true">
            <span></span>
            <span></span>
            <span></span>
          </div>
        </section>
        <div className="patient-command-panel" key={activeTab}>
          {privacyConsentRequired ? (
            <div className="privacy-global-warning">
              You updated privacy settings — please open <strong>Records</strong> and tap <strong>Re-consent</strong> under
              Privacy &amp; consent before using other sections. That confirms your choices for linked caregivers.
            </div>
          ) : null}
          {activeTab === "overview" && (
            <OverviewTab
              onNavigateToVisits={() => openTab("visits")}
              onNavigateToRecords={() => openTab("records")}
            />
          )}
          {activeTab === "visits" && <UpcomingVisits onOpenReminderPreferences={() => openTab("notifications")} />}
          {activeTab === "medications" && <MedicationsSupplies />}
          {activeTab === "health" && <HealthSummary />}
          {activeTab === "records" && (
            <>
              <PrivacyConsentPanel variant="patient" onPendingChange={setPrivacyConsentRequired} />
              {!privacyConsentRequired ? <PatientCareRecordsPanel patientId={user?.id ?? null} /> : null}
            </>
          )}
          {activeTab === "messages" && (
            <MessageCenter
              pendingConversation={pendingConversation}
              onConversationOpened={() => setPendingConversation(null)}
            />
          )}
          {activeTab === "family" && <FamilyAccessPanel />}
          {activeTab === "exercises" && <PatientHEPTab />}
          {activeTab === "notifications" && <NotificationCenter />}
        </div>
      </main>
    </DashboardShell>
  );
}

// overview Tab Component
function OverviewTab({ onNavigateToVisits, onNavigateToRecords }: { onNavigateToVisits: () => void; onNavigateToRecords?: () => void }) {
  const { user } = useAuth();
  const [allVisits, setAllVisits] = useState<ApiVisit[]>([]);
  const [upcomingVisits, setUpcomingVisits] = useState<ApiVisit[]>([]);
  const [careTeam, setCareTeam] = useState<{ id: string; username: string; specialization: string | null }[]>([]);
  const [refillAlerts, setRefillAlerts] = useState<ApiMedication[]>([]);
  const [teamAvailability, setTeamAvailability] = useState<ApiAvailability[]>([]);
  const [recordsOverview, setRecordsOverview] = useState<RecordsOverviewResponse | null>(null);
  const [carePlansLoading, setCarePlansLoading] = useState(true);
  const [carePlansError, setCarePlansError] = useState<string | null>(null);
  const [selectedClinician, setSelectedClinician] = useState<{ id: string; username: string; specialization: string | null } | null>(null);
  const [showRequestModal, setShowRequestModal] = useState(false);
  const [requestClinician, setRequestClinician] = useState<{ id: string; username: string } | null>(null);

  const refreshVisits = useCallback(() => {
    getVisits()
      .then((all) => {
        setAllVisits(all);
        const upcoming = all
          .filter(
            (v) =>
              !["COMPLETED", "CANCELLED", "MISSED", "REJECTED", "RESCHEDULED"].includes(v.status)
          )
          .sort((a, b) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime())
          .slice(0, 2);
        setUpcomingVisits(upcoming);
      })
      .catch(() => { });
  }, []);

  useRefetchOnIntervalAndFocus(refreshVisits, 25000);

  useEffect(() => {
    refreshVisits();

    // Fetch assigned clinicians from actual PatientAssignment records
    api.get("/api/simple-messages/assigned-clinicians")
      .then((res) => {
        const raw = (res.data as { clinicians?: AssignedClinicianApiRow[] }).clinicians ?? [];
        const clinicians = raw.map((c) => ({
          id: c.id,
          username: c.username,
          specialization: c.specialization ?? null,
        }));
        setCareTeam(clinicians);
      })
      .catch(() => { });

    // Fetch approved availability for assigned clinicians (backend handles scoping)
    getMyAvailability()
      .then((slots) => {
        const upcoming = slots
          .filter((s) => new Date(s.date) >= new Date(new Date().toDateString()))
          .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())
          .slice(0, 6);
        setTeamAvailability(upcoming);
      })
      .catch(() => setTeamAvailability([]));

    // Fetch medications with refill due within 7 days
    getMedications({ status: "ACTIVE" })
      .then((meds) => setRefillAlerts(meds.filter((m) => {
        const days = daysUntilRefill(m.refillDueDate);
        return days !== null && days <= 7 && days >= 0;
      })))
      .catch(() => { });

    if (user?.id) {
      setCarePlansLoading(true);
      setCarePlansError(null);
      getRecordsOverview(user.id)
        .then((overview) => setRecordsOverview(overview))
        .catch((e: unknown) => {
          const msg =
            (e as { response?: { data?: { error?: string } } })?.response?.data?.error ||
            "Could not load care plan progress.";
          setRecordsOverview(null);
          setCarePlansError(msg);
        })
        .finally(() => setCarePlansLoading(false));
    } else {
      setRecordsOverview(null);
      setCarePlansLoading(false);
    }
  }, [user?.id, refreshVisits]);

  const activeCarePlan =
    recordsOverview?.carePlan.plans.find((plan) => plan.status === "ACTIVE") ??
    recordsOverview?.carePlan.plans[0] ??
    null;
  const activeCarePlanPercent = recordsOverview?.therapyProgress.carePlanItemProgressPercent ?? 0;
  const urgentRefillCount = refillAlerts.filter((med) => {
    const days = daysUntilRefill(med.refillDueDate);
    return days !== null && days <= 2;
  }).length;

  const clinicianCardKeyDown = (
    event: React.KeyboardEvent<HTMLDivElement>,
    clinician: { id: string; username: string; specialization: string | null }
  ) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    setSelectedClinician(selectedClinician?.id === clinician.id ? null : clinician);
  };

  return (
    <div className="patient-content patient-overview-content">
      <div className="patient-overview-grid">
        <section className="patient-overview-band patient-overview-band--primary">
          <article className="overview-card overview-card--feature">
            <header className="overview-card-header">
              <div className="overview-card-heading">
                <p className="overview-card-kicker">Priority</p>
                <h3 className="card-title">Upcoming Visits</h3>
                <p className="overview-card-subtitle">Track your next confirmed and pending visits in one timeline.</p>
              </div>
              <span className="overview-card-icon" aria-hidden="true"><CalendarDays size={18} strokeWidth={2.3} /></span>
            </header>
            <div className="overview-priority-strip" aria-label="Upcoming visit summary">
              <span className="overview-priority-pill">
                <span className="overview-priority-pill-label">Upcoming</span>
                <span className="overview-priority-pill-value">{upcomingVisits.length}</span>
              </span>
              <span className="overview-priority-pill overview-priority-pill--subtle">
                <span className="overview-priority-pill-label">Care Team</span>
                <span className="overview-priority-pill-value">{careTeam.length}</span>
              </span>
            </div>
            <div className="visits-summary">
              {upcomingVisits.length === 0 ? (
                <div className="overview-status-message">No upcoming visits scheduled.</div>
              ) : (
                upcomingVisits.map((v) => {
                  const { date, time } = formatVisitDateTime(v.scheduledAt);
                  return (
                    <div key={v.id} className="visit-summary-item">
                      <div className="visit-date">{date}, {time}</div>
                      <div className="visit-clinician">
                        {v.clinician.username}
                        {v.clinician.clinicianProfile?.specialization
                          ? ` — ${v.clinician.clinicianProfile.specialization}`
                          : ` — ${visitTypeLabel(v.visitType)}`}
                      </div>
                      <VisitStructuredSummaryPanel visit={v} variant="compact" />
                    </div>
                  );
                })
              )}
            </div>
            <button className="btn-view-all" onClick={onNavigateToVisits}>View All Visits</button>
          </article>

          <article className="overview-card overview-card--feature">
            <header className="overview-card-header">
              <div className="overview-card-heading">
                <p className="overview-card-kicker">Progress</p>
                <h3 className="card-title">Care Plan Progress</h3>
                <p className="overview-card-subtitle">See where you are in your active goals and what needs focus next.</p>
              </div>
              <span className="overview-card-icon" aria-hidden="true"><Activity size={18} strokeWidth={2.3} /></span>
            </header>
            <div className="overview-priority-strip" aria-label="Care plan progress summary">
              <span className="overview-priority-pill">
                <span className="overview-priority-pill-label">Completion</span>
                <span className="overview-priority-pill-value">{activeCarePlanPercent}%</span>
              </span>
              <span className="overview-priority-pill overview-priority-pill--subtle">
                <span className="overview-priority-pill-label">Goals</span>
                <span className="overview-priority-pill-value">{activeCarePlan?.items.length ?? 0}</span>
              </span>
            </div>
            {carePlansLoading ? (
              <div className="overview-status-message">Loading care plan progress...</div>
            ) : carePlansError ? (
              <div className="overview-status-message overview-status-message--danger">{carePlansError}</div>
            ) : recordsOverview?.carePlan.blocked ? (
              <div className="overview-status-message">
                {recordsOverview.carePlan.blockMessage ?? "Care plan is currently unavailable."}
              </div>
            ) : !activeCarePlan ? (
              <div className="overview-status-message">
                No active care plan yet. Your care team will add goals here when ready.
              </div>
            ) : activeCarePlan.items.length === 0 ? (
              <div className="overview-status-message">
                Active care plan found, but no goals have been added yet.
              </div>
            ) : (
              <div className="goals-tracker">
                <div className="goal-item">
                  <div className="goal-header">
                    <span className="goal-name">Overall active care plan</span>
                    <span className="goal-percent-chip">{activeCarePlanPercent}%</span>
                  </div>
                  <div className="progress-bar">
                    <div className="progress-fill" style={{ width: `${activeCarePlanPercent}%` }}></div>
                  </div>
                </div>
                {activeCarePlan.items.map((item) => {
                  const status = user?.id ? latestCarePlanItemStatus(item, user.id) : "NOT_STARTED";
                  const percent = carePlanItemPercent(status);
                  const statusLabel = status.replace("_", " ");
                  const statusClass =
                    status === "COMPLETED" ? "done" : status === "IN_PROGRESS" ? "active" : "todo";
                  return (
                    <div className="goal-item" key={item.id}>
                      <div className="goal-header">
                        <span className="goal-name">{item.title}</span>
                        <div className="goal-progress-group">
                          <span className={`goal-status-badge ${statusClass}`}>{statusLabel}</span>
                          <span className="goal-percent-chip">{percent}%</span>
                        </div>
                      </div>
                      {item.details ? (
                        <div className="goal-details">{item.details}</div>
                      ) : null}
                      <div className="progress-bar">
                        <div className="progress-fill" style={{ width: `${percent}%` }}></div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            <button className="btn-view-all" onClick={onNavigateToRecords}>Open Records</button>
          </article>
        </section>

        <section className="patient-overview-band patient-overview-band--secondary">
          <article className="overview-card">
            <header className="overview-card-header">
              <div className="overview-card-heading">
                <p className="overview-card-kicker">Team</p>
                <h3 className="card-title">Your Care Team</h3>
                <p className="overview-card-subtitle">Open a clinician profile to review recent visits and request a follow-up.</p>
              </div>
              <span className="overview-card-icon" aria-hidden="true"><UserRound size={18} strokeWidth={2.3} /></span>
            </header>
            <div className="clinicians-list">
              {careTeam.length === 0 ? (
                <div className="overview-status-message">No care team assigned yet.</div>
              ) : (
                careTeam.map((c) => (
                  <div
                    key={c.id}
                    className={`clinician-item clinician-item-clickable ${selectedClinician?.id === c.id ? "clinician-item-active" : ""}`}
                    onClick={() => setSelectedClinician(selectedClinician?.id === c.id ? null : c)}
                    onKeyDown={(event) => clinicianCardKeyDown(event, c)}
                    role="button"
                    tabIndex={0}
                    aria-expanded={selectedClinician?.id === c.id}
                    aria-label={`View details for ${c.username}`}
                  >
                    <div className="clinician-avatar">{clinicianAvatar(c.username)}</div>
                    <div className="clinician-info">
                      <div className="clinician-name">{c.username}</div>
                      <div className="clinician-discipline">{c.specialization ?? "Clinician"}</div>
                    </div>
                    <svg className="clinician-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <polyline points={selectedClinician?.id === c.id ? "18 15 12 9 6 15" : "6 9 12 15 18 9"}></polyline>
                    </svg>
                  </div>
                ))
              )}
            </div>

            {selectedClinician && (() => {
              const clinicianVisits = allVisits
                .filter((v) => v.clinician.id === selectedClinician.id)
                .sort((a, b) => new Date(b.scheduledAt).getTime() - new Date(a.scheduledAt).getTime());

              return (
                <div className="clinician-detail-panel">
                  <div className="clinician-detail-header">
                    <div className="clinician-avatar">{clinicianAvatar(selectedClinician.username)}</div>
                    <div className="clinician-detail-copy">
                      <div className="clinician-detail-name">{selectedClinician.username}</div>
                      <div className="clinician-detail-role">{selectedClinician.specialization ?? "Clinician"}</div>
                    </div>
                    <button
                      className="btn-primary btn-primary--compact"
                      onClick={() => {
                        setRequestClinician({ id: selectedClinician.id, username: selectedClinician.username });
                        setShowRequestModal(true);
                      }}
                    >
                      Schedule Visit
                    </button>
                  </div>
                  <h4 className="overview-subheading">Visit History</h4>
                  {clinicianVisits.length === 0 ? (
                    <div className="overview-status-message overview-status-message--subtle">No visit history with this clinician.</div>
                  ) : (
                    <div className="clinician-visit-history">
                      {clinicianVisits.slice(0, 5).map((v) => {
                        const { date, time } = formatVisitDateTime(v.scheduledAt);
                        return (
                          <div key={v.id} className="history-visit-row history-visit-row--with-summary">
                            <div className="history-visit-row-top">
                              <div className="history-visit-date">{date}, {time}</div>
                              <div className="history-visit-type">{visitTypeLabel(v.visitType)}</div>
                              <span className={`history-visit-status status-${v.status.toLowerCase()}`}>
                                {v.status.replace("_", " ")}
                              </span>
                            </div>
                            <VisitStructuredSummaryPanel visit={v} variant="compact" />
                          </div>
                        );
                      })}
                      {clinicianVisits.length > 5 && (
                        <button className="btn-view-all" onClick={onNavigateToVisits}>
                          View all {clinicianVisits.length} visits
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}
          </article>

          <article className="overview-card overview-card--alert">
            <header className="overview-card-header">
              <div className="overview-card-heading">
                <p className="overview-card-kicker">Watchlist</p>
                <h3 className="card-title">Health Alerts</h3>
                <p className="overview-card-subtitle">Medication refill alerts that need action before your next visit.</p>
              </div>
              <span className="overview-card-icon" aria-hidden="true"><AlertTriangle size={18} strokeWidth={2.3} /></span>
            </header>
            <div className="overview-priority-strip" aria-label="Alert summary">
              <span className="overview-priority-pill">
                <span className="overview-priority-pill-label">Active Alerts</span>
                <span className="overview-priority-pill-value">{refillAlerts.length}</span>
              </span>
              <span className="overview-priority-pill overview-priority-pill--warning">
                <span className="overview-priority-pill-label">Urgent</span>
                <span className="overview-priority-pill-value">{urgentRefillCount}</span>
              </span>
            </div>
            <div className="alerts-list-overview">
              {refillAlerts.length === 0 ? (
                <div className="overview-status-message">No active alerts.</div>
              ) : (
                refillAlerts.map((med) => {
                  const days = daysUntilRefill(med.refillDueDate)!;
                  return (
                    <div key={med.id} className="alert-item-overview">
                      <AlertTriangle size={16} strokeWidth={2.2} aria-hidden="true" />
                      <span>
                        {med.name} refill due {days === 0 ? "today" : `in ${days} day${days === 1 ? "" : "s"}`}
                      </span>
                    </div>
                  );
                })
              )}
            </div>
          </article>
        </section>

        <section className="patient-overview-band patient-overview-band--tertiary">
          <article className="overview-card">
            <header className="overview-card-header">
              <div className="overview-card-heading">
                <p className="overview-card-kicker">Availability</p>
                <h3 className="card-title">Care Team Availability</h3>
                <p className="overview-card-subtitle">Approved availability windows for your currently assigned clinicians.</p>
              </div>
              <span className="overview-card-icon" aria-hidden="true"><Clock3 size={18} strokeWidth={2.3} /></span>
            </header>
            <div className="overview-priority-strip" aria-label="Availability summary">
              <span className="overview-priority-pill overview-priority-pill--subtle">
                <span className="overview-priority-pill-label">Upcoming Slots</span>
                <span className="overview-priority-pill-value">{teamAvailability.length}</span>
              </span>
            </div>
            <div className="team-availability-list">
              {teamAvailability.length === 0 ? (
                <div className="overview-status-message">No upcoming availability from your care team.</div>
              ) : (
                teamAvailability.map((slot) => (
                  <div key={slot.id} className="team-avail-item">
                    <div className="team-avail-clinician">
                      <div className="clinician-avatar">
                        {clinicianAvatar(slot.clinician.username)}
                      </div>
                      <div className="team-avail-info">
                        <div className="team-avail-name">{slot.clinician.username}</div>
                        <div className="team-avail-spec">
                          {slot.clinician.clinicianProfile?.specialization ?? "Clinician"}
                        </div>
                      </div>
                    </div>
                    <div className="team-avail-schedule">
                      <div className="team-avail-date">{formatAvailabilityDate(slot.date)}</div>
                      <div className="team-avail-time">{slot.startTime} – {slot.endTime}</div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </article>
        </section>
      </div>

      {/* Visit Request Modal */}
      {showRequestModal && requestClinician && (
        <VisitRequestModal
          clinician={requestClinician}
          careTeam={careTeam}
          onClose={() => { setShowRequestModal(false); setRequestClinician(null); }}
          onCreated={() => { refreshVisits(); setShowRequestModal(false); setRequestClinician(null); }}
        />
      )}
    </div>
  );
}

// ─── HEP Banner ───────────────────────────────────────────────────────────────
function HEPBanner() {
  const [activeCount, setActiveCount] = useState<number | null>(null);

  useEffect(() => {
    async function load() {
      try {
        const { api } = await import("../../lib/axios");
        const res = await api.get("/api/hep");
        const assignments = (res.data as { assignments?: HepAssignmentSummary[] }).assignments ?? [];
        const active = assignments.filter((a) => a.status === "ACTIVE").length;
        setActiveCount(active);
      } catch (e: unknown) {
        console.error(e);
      }
    }
    load();
  }, []);

  if (activeCount === null || activeCount === 0) return null;

  return (
    <div style={{
      display: "flex", alignItems: "center", gap: "0.75rem",
      padding: "0.75rem 1rem", marginBottom: "1rem",
      borderRadius: "10px", background: "#f5f3ff",
      border: "1px solid #c4b5fd",
    }}>
      <span style={{ display: "inline-flex", color: "#6E5B9A" }} aria-hidden="true"><Dumbbell size={22} strokeWidth={2} /></span>
      <div style={{ flex: 1 }}>
        <div style={{ fontWeight: 600, color: "#6E5B9A", fontSize: "0.875rem" }}>
          You have {activeCount} active home exercise{activeCount !== 1 ? "s" : ""}
        </div>
        <div style={{ fontSize: "0.75rem", color: "#6b7280" }}>
          Complete your exercises before your next visit
        </div>
      </div>

      <button
        onClick={() => {
          const btn = document.querySelector('[data-tab="exercises"]') as HTMLElement;
          if (btn) btn.click();
        }}
        style={{ fontSize: "0.75rem", color: "#6E5B9A", fontWeight: 600, background: "none", border: "none", cursor: "pointer" }}
      >
        View Exercises
      </button>
    </div>
  );
}
// Upcoming Visits Component
function UpcomingVisits({ onOpenReminderPreferences }: { onOpenReminderPreferences: () => void }) {
  const { showToast, promptDialog } = useFeedback();
  const [visits, setVisits] = useState<ApiVisit[]>([]);
  const [loading, setLoading] = useState(true);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [showRequestModal, setShowRequestModal] = useState(false);
  const [showRescheduleModal, setShowRescheduleModal] = useState<null | ApiVisit>(null);
  const [rescheduleDateTime, setRescheduleDateTime] = useState("");
  const [rescheduleReason, setRescheduleReason] = useState("");
  const [rescheduleSubmitting, setRescheduleSubmitting] = useState(false);
  const [rescheduleError, setRescheduleError] = useState("");
  const [careTeam, setCareTeam] = useState<{ id: string; username: string; specialization: string | null }[]>([]);

  const [scheduleEvents, setScheduleEvents] = useState<ScheduleEvent[]>([]);

  useEffect(() => {
    const now = new Date();
    const fourWeeks = new Date(now.getTime() + 28 * 24 * 60 * 60 * 1000);
    getSchedule({
      from: now.toISOString(),
      to: fourWeeks.toISOString(),
      includePrepTasks: true,
    }).then(setScheduleEvents).catch(console.error);
  }, []);

  const fetchVisits = useCallback((silent = false) => {
    if (!silent) setLoading(true);
    return getVisits()
      .then(setVisits)
      .catch(() => setVisits([]))
      .finally(() => {
        if (!silent) setLoading(false);
      });
  }, []);

  useRefetchOnIntervalAndFocus(() => fetchVisits(true), 25000);

  useEffect(() => {
    fetchVisits(false);

    // Fetch assigned clinicians from actual PatientAssignment records
    api.get("/api/simple-messages/assigned-clinicians")
      .then((res) => {
        const raw = (res.data as { clinicians?: AssignedClinicianApiRow[] }).clinicians ?? [];
        const clinicians = raw.map((c) => ({
          id: c.id,
          username: c.username,
          specialization: c.specialization ?? null,
        }));
        setCareTeam(clinicians);
      })
      .catch(() => { });
  }, [fetchVisits]);

  const upcomingVisits = visits
    .filter((v) => !["COMPLETED", "CANCELLED", "MISSED", "REJECTED", "RESCHEDULED"].includes(v.status))
    .sort((a, b) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime());

  const pastVisits = visits
    .filter((v) => ["COMPLETED", "CANCELLED", "MISSED"].includes(v.status))
    .sort((a, b) => new Date(b.scheduledAt).getTime() - new Date(a.scheduledAt).getTime());

  const handleConfirm = async (id: string) => {
    setConfirming(id);
    try {
      const updated = await updateVisitStatus(id, "CONFIRMED");
      setVisits((prev) => prev.map((v) => (v.id === id ? updated : v)));
      fetchVisits(true);
    } catch {
      // silently ignore — user can retry
    } finally {
      setConfirming(null);
    }
  };

  const handleCancel = async (id: string) => {
    const reason = await promptDialog("Cancel visit", {
      placeholder: "Please enter a reason for cancellation…",
      confirmLabel: "Cancel visit",
    });
    if (reason === null) return;
    if (!reason.trim()) {
      showToast("Cancellation reason is required.", "error");
      return;
    }
    setCancelling(id);
    try {
      const updated = await updateVisitStatus(id, "CANCELLED", reason.trim());
      setVisits((prev) => prev.map((v) => (v.id === id ? updated : v)));
      fetchVisits(true);
      showToast("Visit cancelled.", "success");
    } catch (err: unknown) {
      showToast(axiosResponseErrorMessage(err) ?? "Failed to cancel visit", "error");
    } finally {
      setCancelling(null);
    }
  };

  const openReschedule = (visit: ApiVisit) => {
    setShowRescheduleModal(visit);
    setRescheduleDateTime("");
    setRescheduleReason("");
    setRescheduleError("");
  };

  const submitReschedule = async () => {
    if (!showRescheduleModal) return;
    if (!rescheduleDateTime) {
      setRescheduleError("Please select a new date/time.");
      return;
    }
    if (!rescheduleReason.trim()) {
      setRescheduleError("Reason for reschedule is required.");
      return;
    }
    setRescheduleSubmitting(true);
    setRescheduleError("");
    try {
      const scheduledAtIso = datetimeLocalInTimeZoneToIso(rescheduleDateTime);
      if (!scheduledAtIso) {
        setRescheduleError("Please select a valid new date/time.");
        setRescheduleSubmitting(false);
        return;
      }
      await submitRescheduleRequest(showRescheduleModal.id, {
        scheduledAt: scheduledAtIso,
        reason: rescheduleReason.trim(),
      });
      setShowRescheduleModal(null);
      showToast("Reschedule request submitted for admin review.", "success");
      await fetchVisits(true);
    } catch (err: unknown) {
      setRescheduleError(axiosResponseErrorMessage(err) ?? "Failed to submit reschedule request.");
    } finally {
      setRescheduleSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="patient-content">
        <div className="content-header"><h2 className="section-title">Upcoming Visits</h2></div>
        <div style={{ padding: "3rem", textAlign: "center", color: "#6b7280" }}>Loading visits...</div>
      </div>
    );
  }

  return (
    <div className="patient-content">
      <div className="content-header">
        <h2 className="section-title">Visits</h2>
        <button className="btn-primary" onClick={() => setShowRequestModal(true)}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <line x1="12" y1="5" x2="12" y2="19"></line>
            <line x1="5" y1="12" x2="19" y2="12"></line>
          </svg>
          Request a Visit
        </button>
      </div>
      <HEPBanner />

      <ScheduleCalendar
        events={scheduleEvents}
        initialView="timeGridWeek"
        onOpenReminderPreferences={onOpenReminderPreferences}
        onAction={(action, event) => {
          if (action === "confirm") handleConfirm(event.id);
          if (action === "cancel") handleCancel(event.id);
          if (action === "reschedule") openReschedule(
            visits.find((v) => v.id === event.id) ?? visits[0]
          );
        }}
      />

      {/* Upcoming */}
      <h3 style={{ fontSize: "1rem", color: "#374151", margin: "1rem 0 0.5rem" }}>Upcoming</h3>
      <div className="visits-container">
        {upcomingVisits.length === 0 ? (
          <div style={{ padding: "2rem", textAlign: "center", color: "#6b7280" }}>
            <p>No upcoming visits scheduled.</p>
            <p style={{ fontSize: "0.9rem", marginTop: "0.5rem" }}>Request a new visit using the button above.</p>
          </div>
        ) : (
          upcomingVisits.map((visit) => {
            const { date, time } = formatVisitDateTime(visit.scheduledAt);
            const avatar = clinicianAvatar(visit.clinician.username);
            const discipline = visit.clinician.clinicianProfile?.specialization ?? visitTypeLabel(visit.visitType);
            const isConfirmed = visit.status === "CONFIRMED";
            const canCancel = !["COMPLETED", "CANCELLED", "MISSED", "REJECTED"].includes(visit.status);

            return (
              <div key={visit.id} className="visit-card-large">
                <div className="visit-card-header">
                  <div className="visit-date-time">
                    <div className="visit-date-large">{date}</div>
                    <div className="visit-time-large">{time}</div>
                  </div>
                  <span className="visit-status-badge">{visit.status.replace("_", " ")}</span>
                </div>

                <div className="visit-clinician-info">
                  <div className="clinician-avatar-large">{avatar}</div>
                  <div className="clinician-details">
                    <div className="clinician-name-large">{visit.clinician.username}</div>
                    <div className="clinician-discipline-large">{discipline}</div>
                  </div>
                </div>

                <div className="visit-purpose">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
                    <polyline points="14 2 14 8 20 8"></polyline>
                    <line x1="16" y1="13" x2="8" y2="13"></line>
                    <line x1="16" y1="17" x2="8" y2="17"></line>
                  </svg>
                  <span>{visit.purpose ?? visitTypeLabel(visit.visitType)}</span>
                </div>

                {visit.address && (
                  <div className="visit-address">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path>
                      <circle cx="12" cy="10" r="3"></circle>
                    </svg>
                    <span>{visit.address}</span>
                  </div>
                )}

                <div className="visit-actions">
                  {visit.status === "SCHEDULED" && (
                    <button
                      className="btn-confirm"
                      disabled={confirming === visit.id}
                      onClick={() => handleConfirm(visit.id)}
                    >
                      {confirming === visit.id ? "Confirming..." : "Confirm Visit"}
                    </button>
                  )}
                  {isConfirmed && (
                    <button className="btn-confirm" disabled style={{ opacity: 0.6 }}>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem" }}>
                        <CheckCircle2 size={15} strokeWidth={2.2} />
                        Confirmed
                      </span>
                    </button>
                  )}
                  {["CONFIRMED", "SCHEDULED", "REQUESTED"].includes(visit.status) && (
                    <button
                      className="btn-secondary"
                      onClick={() => openReschedule(visit)}
                      disabled={cancelling === visit.id}
                    >
                      Request Reschedule
                    </button>
                  )}
                  {canCancel && (
                    <button
                      className="btn-cancel-visit"
                      disabled={cancelling === visit.id}
                      onClick={() => handleCancel(visit.id)}
                    >
                      {cancelling === visit.id ? "Cancelling..." : "Cancel"}
                    </button>
                  )}
                </div>
                <VisitStructuredSummaryPanel visit={visit} />
              </div>
            );
          })
        )}
      </div>

      {/* Past Visits */}
      {pastVisits.length > 0 && (
        <>
          <h3 style={{ fontSize: "1rem", color: "#374151", margin: "1.5rem 0 0.5rem" }}>Past Visits</h3>
          <div className="visits-container">
            {pastVisits.slice(0, 5).map((visit) => {
              const { date, time } = formatVisitDateTime(visit.scheduledAt);
              return (
                <div key={visit.id} className="visit-card-large" style={{ opacity: 0.75 }}>
                  <div className="visit-card-header">
                    <div className="visit-date-time">
                      <div className="visit-date-large">{date}</div>
                      <div className="visit-time-large">{time}</div>
                    </div>
                    <span className={`visit-status-badge status-${visit.status.toLowerCase()}`}>
                      {visit.status.replace("_", " ")}
                    </span>
                  </div>
                  <div className="visit-clinician-info">
                    <div className="clinician-avatar-large">{clinicianAvatar(visit.clinician.username)}</div>
                    <div className="clinician-details">
                      <div className="clinician-name-large">{visit.clinician.username}</div>
                      <div className="clinician-discipline-large">
                        {visit.clinician.clinicianProfile?.specialization ?? visitTypeLabel(visit.visitType)}
                      </div>
                    </div>
                  </div>
                  <VisitStructuredSummaryPanel visit={visit} />
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* Visit Request Modal */}
      {showRequestModal && (
        <VisitRequestModal
          clinician={null}
          careTeam={careTeam}
          onClose={() => setShowRequestModal(false)}
          onCreated={() => { fetchVisits(); setShowRequestModal(false); }}
        />
      )}

      {showRescheduleModal && (
        <div className="modal-overlay" onClick={() => setShowRescheduleModal(null)}>
          <div className="modal-content visit-request-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>Request Reschedule</h3>
              <button className="modal-close" onClick={() => setShowRescheduleModal(null)}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <line x1="18" y1="6" x2="6" y2="18"></line>
                  <line x1="6" y1="6" x2="18" y2="18"></line>
                </svg>
              </button>
            </div>
            <div className="modal-body">
              <div className="form-group">
                <label>New date & time</label>
                <input
                  type="datetime-local"
                  value={rescheduleDateTime}
                  onChange={(e) => setRescheduleDateTime(e.target.value)}
                  className="form-input"
                  disabled={rescheduleSubmitting}
                />
              </div>
              <div className="form-group">
                <label>Reason for reschedule *</label>
                <textarea
                  value={rescheduleReason}
                  onChange={(e) => setRescheduleReason(e.target.value)}
                  rows={3}
                  className="form-textarea"
                  disabled={rescheduleSubmitting}
                />
              </div>
              {rescheduleError && <div className="visit-request-error">{rescheduleError}</div>}
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setShowRescheduleModal(null)}
                disabled={rescheduleSubmitting}
              >
                Close
              </button>
              <button
                type="button"
                className="btn-primary"
                onClick={() => void submitReschedule()}
                disabled={rescheduleSubmitting}
              >
                {rescheduleSubmitting ? "Submitting..." : "Submit Request"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// Medications & Supplies Component
function MedicationsSupplies() {
  const [medications, setMedications] = useState<ApiMedication[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    getMedications({ status: "ACTIVE" })
      .then(setMedications)
      .catch(() => setMedications([]))
      .finally(() => setLoading(false));
  }, []);

  // Medications with refill due within 7 days
  const refillReminders = medications.filter((m) => {
    const days = daysUntilRefill(m.refillDueDate);
    return days !== null && days <= 7 && days >= 0;
  });

  return (
    <div className="patient-content">
      <div className="content-header">
        <h2 className="section-title">Medications & Supplies</h2>
      </div>

      <div className="medications-supplies-container">
        {/* Medications Section */}
        <div className="medications-section">
          <div className="section-header-inline">
            <h3 className="subsection-title">Active Medications</h3>
          </div>

          {loading ? (
            <div style={{ color: "#6b7280", padding: "1rem 0" }}>Loading medications...</div>
          ) : medications.length === 0 ? (
            <div style={{ color: "#6b7280", padding: "1rem 0" }}>No active medications on record.</div>
          ) : (
            <div className="medications-list-full">
              {medications.map((med) => (
                <div key={med.id} className={`medication-card ${medicationCardClass(med.riskLevel)}`}>
                  <div className="medication-header">
                    <div className="medication-name">{med.name}</div>
                    {med.riskLevel === "HIGH_RISK" && (
                      <span className="risk-badge-med">High Risk</span>
                    )}
                    {med.riskLevel === "CHANGED" && (
                      <span className="changed-badge">Recently Changed</span>
                    )}
                  </div>
                  <div className="medication-dosage">{med.dosage}</div>
                  {med.frequency && (
                    <div className="medication-dosage">{med.frequency}</div>
                  )}
                  {med.lastChangedAt && (
                    <div className="medication-changed">
                      Changed: {new Date(med.lastChangedAt).toLocaleDateString()}
                    </div>
                  )}
                  <div className="medication-actions">
                    <button className="btn-text-small">Set Reminder</button>
                    <button className="btn-text-small">Request Refill</button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {refillReminders.length > 0 && (
            <div className="reminders-alerts">
              {refillReminders.map((med) => {
                const days = daysUntilRefill(med.refillDueDate)!;
                return (
                  <div key={med.id} className="reminder-item">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <circle cx="12" cy="12" r="10"></circle>
                      <polyline points="12 6 12 12 16 14"></polyline>
                    </svg>
                    <span>
                      {med.name} refill due {days === 0 ? "today" : `in ${days} day${days === 1 ? "" : "s"}`}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Supplies Section — still placeholder until supply orders are in scope */}
        <div className="supplies-section">
          <div className="section-header-inline">
            <h3 className="subsection-title">DME Supplies</h3>
          </div>
          <div style={{ color: "#6b7280", padding: "1rem 0", fontSize: "0.9rem" }}>
            Supply order tracking coming soon.
          </div>
        </div>
      </div>
    </div>
  );
}

// Health Summary Component
function HealthSummary() {
  const { user } = useAuth();
  const [latest, setLatest] = useState<Partial<Record<VitalType, ApiVital>>>({});
  const [recordsOverview, setRecordsOverview] = useState<RecordsOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!user?.id) {
      setLoading(false);
      return;
    }
    setLoading(true);
    Promise.allSettled([getLatestVitals(user.id), getRecordsOverview(user.id)])
      .then(([vitalsResult, overviewResult]) => {
        if (vitalsResult.status === "fulfilled") setLatest(vitalsResult.value);
        else setLatest({});

        if (overviewResult.status === "fulfilled") setRecordsOverview(overviewResult.value);
        else setRecordsOverview(null);
      })
      .finally(() => setLoading(false));
  }, [user?.id]);

  // The vital types we want to display on the overview card
  const displayTypes: VitalType[] = [
    "BLOOD_PRESSURE",
    "HEART_RATE",
    "PAIN_LEVEL",
    "WEIGHT",
  ];

  const insights = [
    {
      type: "warning",
      title: "Mobility Decline Detected",
      message: "AI analysis shows a slight decline in mobility over the past week. Consider discussing with your physical therapist.",
    },
    {
      type: "info",
      title: "Fall Risk Assessment",
      message: "Based on recent assessments, fall risk factors have been identified. Safety measures are in place.",
    },
  ];
  const activeCarePlan =
    recordsOverview?.carePlan.plans.find((plan) => plan.status === "ACTIVE") ??
    recordsOverview?.carePlan.plans[0] ??
    null;
  const activeCarePlanPercent = recordsOverview?.therapyProgress.carePlanItemProgressPercent ?? 0;
  const carePlanCounts = recordsOverview?.therapyProgress.carePlanItemCounts ?? {
    total: activeCarePlan?.items.length ?? 0,
    completed: 0,
    inProgress: 0,
    notStarted: 0,
  };
  const circumference = 2 * Math.PI * 50;
  const circleOffset = circumference * (1 - activeCarePlanPercent / 100);

  return (
    <div className="patient-content">
      <div className="content-header">
        <h2 className="section-title">Health Summary & Trends</h2>
      </div>

      <div className="health-container">
        {/* Recent Vitals */}
        <div className="vitals-section">
          <h3 className="subsection-title">Recent Vitals & Assessments</h3>
          {loading ? (
            <div style={{ color: "#6b7280", padding: "1rem 0" }}>Loading vitals...</div>
          ) : (
            <div className="vitals-grid">
              {displayTypes.map((type) => {
                const vital = latest[type];
                if (!vital) {
                  return (
                    <div key={type} className="vital-card">
                      <div className="vital-name">{vitalTypeLabel(type)}</div>
                      <div className="vital-value" style={{ color: "#9ca3af", fontSize: "1rem" }}>—</div>
                      <div className="vital-meta"><span className="vital-date">No data</span></div>
                    </div>
                  );
                }
                const recordedDate = new Date(vital.recordedAt);
                const isToday = recordedDate.toDateString() === new Date().toDateString();
                const dateLabel = isToday
                  ? "Today"
                  : recordedDate.toLocaleDateString("en-US", { month: "short", day: "numeric" });

                return (
                  <div key={type} className="vital-card">
                    <div className="vital-name">{vitalTypeLabel(type)}</div>
                    <div className="vital-value">{formatVitalValue(vital)}</div>
                    <div className="vital-meta">
                      <span className="vital-date">{dateLabel}</span>
                      <span className={`vital-trend ${vitalTrendClass(vital.trend)}`}>
                        {vital.trend === "IMPROVING" && (
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <polyline points="23 6 13.5 15.5 8.5 10.5 1 18"></polyline>
                            <polyline points="17 6 23 6 23 12"></polyline>
                          </svg>
                        )}
                        {vital.trend === "DECLINING" && (
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <polyline points="23 18 13.5 8.5 8.5 13.5 1 6"></polyline>
                            <polyline points="17 18 23 18 23 12"></polyline>
                          </svg>
                        )}
                        {vital.trend.charAt(0) + vital.trend.slice(1).toLowerCase()}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* AI Insights — static until AI layer is built */}
        <div className="insights-section">
          <h3 className="subsection-title">AI-Powered Insights</h3>
          <div className="insights-list">
            {insights.map((insight, idx) => (
              <div key={idx} className={`insight-card insight-${insight.type}`}>
                <div className="insight-icon">
                  {insight.type === "warning" ? (
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path>
                      <line x1="12" y1="9" x2="12" y2="13"></line>
                      <line x1="12" y1="17" x2="12.01" y2="17"></line>
                    </svg>
                  ) : (
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <circle cx="12" cy="12" r="10"></circle>
                      <line x1="12" y1="16" x2="12" y2="12"></line>
                      <line x1="12" y1="8" x2="12.01" y2="8"></line>
                    </svg>
                  )}
                </div>
                <div className="insight-content">
                  <div className="insight-title">{insight.title}</div>
                  <div className="insight-message">{insight.message}</div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Progress Visuals */}
        <div className="progress-section">
          <h3 className="subsection-title">Therapy Progress</h3>
          {recordsOverview?.carePlan.blocked ? (
            <div style={{ color: "#6b7280", padding: "1rem 0", fontSize: "0.9rem" }}>
              {recordsOverview.carePlan.blockMessage ?? "Care plan progress is currently unavailable."}
            </div>
          ) : !activeCarePlan ? (
            <div style={{ color: "#6b7280", padding: "1rem 0", fontSize: "0.9rem" }}>
              No care plan progress available yet.
            </div>
          ) : (
            <div className="progress-visuals">
              <div className="progress-visual-card">
                <div className="progress-visual-title">Active Care Plan Started</div>
                <div className="progress-circle">
                  <svg width="120" height="120" viewBox="0 0 120 120">
                    <circle cx="60" cy="60" r="50" stroke="#e5e7eb" strokeWidth="10" fill="none"></circle>
                    <circle
                      cx="60"
                      cy="60"
                      r="50"
                      stroke="#6E5B9A"
                      strokeWidth="10"
                      fill="none"
                      strokeDasharray={`${circumference}`}
                      strokeDashoffset={`${circleOffset}`}
                      transform="rotate(-90 60 60)"
                    ></circle>
                  </svg>
                  <div className="progress-percentage">{activeCarePlanPercent}%</div>
                </div>
              </div>
              <div className="progress-visual-card">
                <div className="progress-visual-title">Care Plan Items</div>
                <div style={{ color: "#374151", fontSize: "0.9rem", lineHeight: 1.6 }}>
                  <strong>{carePlanCounts.total}</strong> total item{carePlanCounts.total === 1 ? "" : "s"}
                  <br />
                  <strong>{carePlanCounts.completed}</strong>{" "}
                  completed
                  <br />
                  <strong>{carePlanCounts.inProgress}</strong>{" "}
                  in progress
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}


// ─── Family & Caregivers Panel ───────────────────────────────────────────────
function FamilyAccessPanel() {
  const { confirmDialog } = useFeedback();
  const [links, setLinks] = useState<ApiCaregiverLink[]>([]);
  const [invitations, setInvitations] = useState<ApiInvitation[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAddModal, setShowAddModal] = useState(false);
  const [showCodeResult, setShowCodeResult] = useState<ApiInvitation | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const fetchData = async () => {
    setLoading(true);
    try {
      const [linksData, invData] = await Promise.all([
        getCaregiverLinks({ active: true }),
        getInvitations(),
      ]);
      setLinks(linksData);
      setInvitations(invData);
    } catch {
      /* leave empty on error */
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { fetchData(); }, []);

  const handleRevoke = async (id: string) => {
    setRevokingId(id);
    try {
      await revokeInvitation(id);
      setInvitations((prev) => prev.map((inv) => inv.id === id ? { ...inv, status: "REVOKED" as const } : inv));
    } catch { /* ignore */ }
    finally { setRevokingId(null); }
  };

  const handleRemoveLink = async (id: string) => {
    const ok = await confirmDialog(
      "Remove caregiver access?",
      "They will no longer be able to view your information.",
      { danger: true, confirmLabel: "Remove access" }
    );
    if (!ok) return;
    setRemovingId(id);
    try {
      await removeCaregiverLink(id);
      setLinks((prev) => prev.filter((l) => l.id !== id));
    } catch { /* ignore */ }
    finally { setRemovingId(null); }
  };

  const handleTogglePrimary = async (link: ApiCaregiverLink) => {
    setTogglingId(link.id);
    try {
      const updated = await updateCaregiverLink(link.id, { isPrimary: !link.isPrimary });
      setLinks((prev) => prev.map((l) => {
        if (l.id === updated.id) return updated;
        if (updated.isPrimary && l.isPrimary && l.id !== updated.id) return { ...l, isPrimary: false };
        return l;
      }));
    } catch { /* ignore */ }
    finally { setTogglingId(null); }
  };

  const handleInvitationCreated = (inv: ApiInvitation) => {
    setShowAddModal(false);
    setShowCodeResult(inv);
    setInvitations((prev) => [inv, ...prev]);
  };

  const handleShare = async (inv: ApiInvitation) => {
    const text = `Your caregiver access code for MediHealth is: ${inv.code}\n\nGo to ${window.location.origin}/register/caregiver to sign up and enter this code.\n\nThis code expires in 72 hours.`;
    if (navigator.share) {
      try {
        await navigator.share({ title: "MediHealth Caregiver Code", text });
        return;
      } catch { /* user cancelled share, fall through to clipboard */ }
    }
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch { /* ignore */ }
  };

  const pendingInvitations = invitations.filter((i) => i.status === "PENDING");
  const pastInvitations = invitations.filter((i) => i.status !== "PENDING");

  return (
    <div className="patient-content">
      <div className="content-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h2 className="section-title">Family &amp; Caregivers</h2>
        <button className="btn-primary" onClick={() => setShowAddModal(true)}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight: 6, verticalAlign: "middle" }}>
            <path d="M16 21v-2a4 4 0 00-4-4H5a4 4 0 00-4-4v2"></path>
            <circle cx="8.5" cy="7" r="4"></circle>
            <line x1="20" y1="8" x2="20" y2="14"></line>
            <line x1="23" y1="11" x2="17" y2="11"></line>
          </svg>
          Add Caregiver
        </button>
      </div>

      {loading ? (
        <div style={{ padding: "2rem", textAlign: "center", color: "#6b7280" }}>Loading...</div>
      ) : (
        <div className="family-container">
          {/* ── Linked Caregivers ── */}
          <div className="cg-section-card">
            <h3 className="cg-section-title">Linked Caregivers</h3>
            {links.length === 0 ? (
              <div className="cg-empty">
                <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#d1d5db" strokeWidth="1.5" style={{ marginBottom: 8 }}>
                  <path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4-4v2"></path>
                  <circle cx="9" cy="7" r="4"></circle>
                  <path d="M23 21v-2a4 4 0 00-3-3.87"></path>
                  <path d="M16 3.13a4 4 0 010 7.75"></path>
                </svg>
                <p>No caregivers linked yet.</p>
                <p style={{ fontSize: "0.82rem", color: "#9ca3af" }}>Use the "Add Caregiver" button to invite one.</p>
              </div>
            ) : (
              <div className="cg-link-list">
                {links.map((link) => (
                  <div key={link.id} className="cg-link-row">
                    <div className="cg-link-avatar">
                      {(link.caregiver.caregiverProfile?.legalFirstName?.[0] || link.caregiver.username[0]).toUpperCase()}
                    </div>
                    <div className="cg-link-info">
                      <div className="cg-link-name">
                        {caregiverDisplayName(link)}
                        {link.isPrimary && <span className="cg-primary-badge">Primary MPOA</span>}
                      </div>
                      <div className="cg-link-meta">
                        {link.caregiver.email}
                        {link.relationship ? ` \u00B7 ${link.relationship}` : ""}
                      </div>
                    </div>
                    <div className="cg-link-actions">
                      <button
                        className={`cg-btn-toggle-primary ${link.isPrimary ? "active" : ""}`}
                        onClick={() => handleTogglePrimary(link)}
                        disabled={togglingId === link.id}
                        title={link.isPrimary ? "Remove primary MPOA" : "Set as primary MPOA"}
                      >
                        {link.isPrimary ? "Primary" : "Set Primary"}
                      </button>
                      <button
                        className="cg-btn-remove"
                        onClick={() => handleRemoveLink(link.id)}
                        disabled={removingId === link.id}
                      >
                        {removingId === link.id ? "Removing..." : "Remove"}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* ── Pending Invitations ── */}
          {pendingInvitations.length > 0 && (
            <div className="cg-section-card">
              <h3 className="cg-section-title">Pending Invitations</h3>
              <div className="cg-inv-list">
                {pendingInvitations.map((inv) => (
                  <div key={inv.id} className="cg-inv-row">
                    <div className="cg-inv-info">
                      <div className="cg-inv-name">{inv.firstName} {inv.lastName}</div>
                      <div className="cg-inv-meta">{inv.email} &middot; {inv.phoneNumber}</div>
                      <div className="cg-inv-expiry">{formatExpiryCountdown(inv.expiresAt)}</div>
                    </div>
                    <div className="cg-inv-code-display">
                      <span className="cg-inv-code">{inv.code}</span>
                    </div>
                    <div className="cg-inv-actions">
                      <button className="cg-btn-share" onClick={() => handleShare(inv)}>
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <circle cx="18" cy="5" r="3"></circle>
                          <circle cx="6" cy="12" r="3"></circle>
                          <circle cx="18" cy="19" r="3"></circle>
                          <line x1="8.59" y1="13.51" x2="15.42" y2="17.49"></line>
                          <line x1="15.41" y1="6.51" x2="8.59" y2="10.49"></line>
                        </svg>
                        Share
                      </button>
                      <button
                        className="cg-btn-revoke"
                        onClick={() => handleRevoke(inv.id)}
                        disabled={revokingId === inv.id}
                      >
                        {revokingId === inv.id ? "..." : "Revoke"}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* ── Past Invitations ── */}
          {pastInvitations.length > 0 && (
            <div className="cg-section-card">
              <h3 className="cg-section-title">Invitation History</h3>
              <div className="cg-inv-list">
                {pastInvitations.map((inv) => (
                  <div key={inv.id} className="cg-inv-row past">
                    <div className="cg-inv-info">
                      <div className="cg-inv-name">{inv.firstName} {inv.lastName}</div>
                      <div className="cg-inv-meta">{inv.email}</div>
                    </div>
                    <span className={`cg-inv-status-badge ${invitationStatusClass(inv.status)}`}>
                      {inv.status}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── Add Caregiver Modal ── */}
      {showAddModal && (
        <AddCaregiverModal
          onClose={() => setShowAddModal(false)}
          onCreated={handleInvitationCreated}
        />
      )}

      {/* ── Code Result Modal (shown after successful creation) ── */}
      {showCodeResult && (
        <div className="modal-overlay" onClick={() => setShowCodeResult(null)}>
          <div className="modal-content cg-code-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>Invitation Created</h3>
              <button className="modal-close" onClick={() => setShowCodeResult(null)}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <line x1="18" y1="6" x2="6" y2="18"></line>
                  <line x1="6" y1="6" x2="18" y2="18"></line>
                </svg>
              </button>
            </div>
            <div className="modal-body" style={{ textAlign: "center" }}>
              <div className="cg-code-success-icon">
                <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="#22c55e" strokeWidth="2">
                  <path d="M22 11.08V12a10 10 0 11-5.93-9.14"></path>
                  <polyline points="22 4 12 14.01 9 11.01"></polyline>
                </svg>
              </div>
              <p style={{ color: "#4b5563", margin: "0.75rem 0 0.5rem" }}>
                Share this code with <strong>{showCodeResult.firstName} {showCodeResult.lastName}</strong>:
              </p>
              <div className="cg-code-display-large">{showCodeResult.code}</div>
              <p className="cg-code-expiry-note">
                This code expires in 72 hours. The caregiver should visit{" "}
                <strong>{window.location.origin}/register/caregiver</strong> and enter this code during sign up.
              </p>
              <div className="cg-code-actions">
                <button className="btn-primary" onClick={() => handleShare(showCodeResult)}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight: 6, verticalAlign: "middle" }}>
                    <circle cx="18" cy="5" r="3"></circle>
                    <circle cx="6" cy="12" r="3"></circle>
                    <circle cx="18" cy="19" r="3"></circle>
                    <line x1="8.59" y1="13.51" x2="15.42" y2="17.49"></line>
                    <line x1="15.41" y1="6.51" x2="8.59" y2="10.49"></line>
                  </svg>
                  {copied ? "Copied!" : "Share Code"}
                </button>
                <button className="btn-secondary" onClick={() => setShowCodeResult(null)}>Done</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Add Caregiver Modal ─────────────────────────────────────────────────────
function AddCaregiverModal({ onClose, onCreated }: { onClose: () => void; onCreated: (inv: ApiInvitation) => void }) {
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const formatPhone = (value: string): string => {
    const nums = value.replace(/\D/g, "");
    if (nums.length <= 3) return nums;
    if (nums.length <= 6) return `(${nums.slice(0, 3)}) ${nums.slice(3)}`;
    return `(${nums.slice(0, 3)}) ${nums.slice(3, 6)}-${nums.slice(6, 10)}`;
  };

  const handleSubmit = async () => {
    if (!firstName.trim() || !lastName.trim() || !email.trim() || !phoneNumber.trim()) {
      setError("All fields are required.");
      return;
    }
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email.trim())) {
      setError("Please enter a valid email address.");
      return;
    }
    if (phoneNumber.replace(/\D/g, "").length < 10) {
      setError("Please enter a valid phone number.");
      return;
    }

    setSubmitting(true);
    setError("");
    try {
      const inv = await createInvitation({
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        email: email.trim(),
        phoneNumber: phoneNumber.trim(),
      });
      onCreated(inv);
    } catch (err: unknown) {
      setError(axiosResponseErrorMessage(err) ?? "Failed to create invitation.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content cg-add-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>Add Caregiver</h3>
          <button className="modal-close" onClick={onClose}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <line x1="18" y1="6" x2="6" y2="18"></line>
              <line x1="6" y1="6" x2="18" y2="18"></line>
            </svg>
          </button>
        </div>
        <div className="modal-body">
          <p style={{ color: "#6b7280", fontSize: "0.88rem", marginBottom: "1rem" }}>
            Enter the caregiver's details. A one-time access code will be generated for them to sign up.
          </p>

          {error && <div className="visit-request-error">{error}</div>}

          <div className="form-row-inline">
            <div className="form-group">
              <label>Legal First Name</label>
              <input
                type="text"
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                placeholder="Jane"
                className="form-input"
                disabled={submitting}
              />
            </div>
            <div className="form-group">
              <label>Legal Last Name</label>
              <input
                type="text"
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                placeholder="Doe"
                className="form-input"
                disabled={submitting}
              />
            </div>
          </div>

          <div className="form-group">
            <label>Email Address</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="jane.doe@example.com"
              className="form-input"
              disabled={submitting}
            />
          </div>

          <div className="form-group">
            <label>Phone Number</label>
            <input
              type="tel"
              value={phoneNumber}
              onChange={(e) => setPhoneNumber(formatPhone(e.target.value))}
              placeholder="(555) 123-4567"
              className="form-input"
              disabled={submitting}
              maxLength={14}
            />
          </div>
        </div>
        <div className="modal-footer">
          <button className="btn-secondary" onClick={onClose} disabled={submitting}>Cancel</button>
          <button className="btn-primary" onClick={handleSubmit} disabled={submitting}>
            {submitting ? "Creating..." : "Generate Invitation Code"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Shared Visit Request Modal ──────────────────────────────────────────────
const VISIT_TYPES: { value: VisitType; label: string }[] = [
  { value: "HOME_HEALTH", label: "Home Health" },
  { value: "WOUND_CARE", label: "Wound Care" },
  { value: "PHYSICAL_THERAPY", label: "Physical Therapy" },
  { value: "OCCUPATIONAL_THERAPY", label: "Occupational Therapy" },
  { value: "SPEECH_THERAPY", label: "Speech Therapy" },
  { value: "MEDICATION_REVIEW", label: "Medication Review" },
  { value: "POST_DISCHARGE", label: "Post-Discharge" },
  { value: "ROUTINE_CHECKUP", label: "Routine Check-Up" },
  { value: "OTHER", label: "Other" },
];

interface VisitRequestModalProps {
  clinician: { id: string; username: string } | null;
  careTeam: { id: string; username: string; specialization: string | null }[];
  onClose: () => void;
  onCreated: () => void;
}

function VisitRequestModal({ clinician, careTeam, onClose, onCreated }: VisitRequestModalProps) {
  const [selectedClinicianId, setSelectedClinicianId] = useState(clinician?.id || "");
  const [scheduledDate, setScheduledDate] = useState("");
  const [scheduledTime, setScheduledTime] = useState("09:00");
  const [visitType, setVisitType] = useState<VisitType>("ROUTINE_CHECKUP");
  const [purpose, setPurpose] = useState("");
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const handleSubmit = async () => {
    if (!selectedClinicianId || !scheduledDate || !scheduledTime) {
      setError("Please select a clinician, date, and time.");
      return;
    }

    setSubmitting(true);
    setError("");

    try {
      const scheduledAt = zonedDateTimeToIso(scheduledDate, scheduledTime);
      if (!scheduledAt) {
        setError("Please select a valid date and time.");
        setSubmitting(false);
        return;
      }
      await createVisitRequest({
        clinicianId: selectedClinicianId,
        scheduledAt,
        visitType,
        purpose: purpose || undefined,
        notes: notes || undefined,
      });
      onCreated();
    } catch (err: unknown) {
      setError(axiosResponseErrorMessage(err) ?? "Failed to submit visit request.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content visit-request-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>Request a Visit</h3>
          <button className="modal-close" onClick={onClose}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <line x1="18" y1="6" x2="6" y2="18"></line>
              <line x1="6" y1="6" x2="18" y2="18"></line>
            </svg>
          </button>
        </div>
        <div className="modal-body">
          <p className="visit-request-note">
            Your visit request will be submitted for admin approval. You'll see it in your Visits tab once confirmed.
          </p>

          {error && (
            <div className="visit-request-error">{error}</div>
          )}

          <div className="form-group">
            <label>Clinician</label>
            {clinician ? (
              <div className="visit-request-clinician-badge">
                {clinician.username}
              </div>
            ) : (
              <select
                value={selectedClinicianId}
                onChange={(e) => setSelectedClinicianId(e.target.value)}
                className="form-select"
              >
                <option value="">-- Select a clinician --</option>
                {careTeam.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.username} {c.specialization ? `(${c.specialization})` : ""}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="form-row-inline">
            <div className="form-group">
              <label>Preferred Date</label>
              <input
                type="date"
                value={scheduledDate}
                onChange={(e) => setScheduledDate(e.target.value)}
                min={new Date().toISOString().split("T")[0]}
                className="form-input"
              />
            </div>
            <div className="form-group">
              <label>Preferred Time</label>
              <input
                type="time"
                value={scheduledTime}
                onChange={(e) => setScheduledTime(e.target.value)}
                className="form-input"
              />
            </div>
          </div>

          <div className="form-group">
            <label>Visit Type</label>
            <select
              value={visitType}
              onChange={(e) => setVisitType(e.target.value as VisitType)}
              className="form-select"
            >
              {VISIT_TYPES.map((t) => (
                <option key={t.value} value={t.value}>{t.label}</option>
              ))}
            </select>
          </div>

          <div className="form-group">
            <label>Purpose / Reason</label>
            <input
              type="text"
              value={purpose}
              onChange={(e) => setPurpose(e.target.value)}
              placeholder="e.g. Follow-up on knee rehab"
              className="form-input"
            />
          </div>

          <div className="form-group">
            <label>Additional Notes (optional)</label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Any additional details for the care team..."
              rows={3}
              className="form-textarea"
            />
          </div>
        </div>
        <div className="modal-footer">
          <button className="btn-secondary" onClick={onClose}>Cancel</button>
          <button
            className="btn-primary"
            onClick={handleSubmit}
            disabled={submitting || !selectedClinicianId || !scheduledDate}
          >
            {submitting ? "Submitting..." : "Submit Request"}
          </button>
        </div>
      </div>
    </div>
  );
}
