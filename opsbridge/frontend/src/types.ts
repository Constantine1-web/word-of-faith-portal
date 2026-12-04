export type RoleCode = "ADMIN" | "IT_MANAGER" | "ENGINEER" | "EMPLOYEE";

export interface EngineerProfileSummary {
  id: number;
  specialisation: string;
  availability: "AVAILABLE" | "BUSY" | "ON_LEAVE" | "OFFLINE";
  active_workload: number;
  max_workload: number;
  utilization_pct: number;
  on_call: boolean;
  engineer_skills: Array<{
    id: number;
    proficiency: number;
    skill: { id: number; name: string; slug: string; category: string };
  }>;
}

export interface User {
  id: number;
  email: string;
  full_name: string;
  role: number;
  role_code: RoleCode;
  role_name: string;
  department: number | null;
  department_name: string | null;
  phone: string;
  job_title: string;
  is_active: boolean;
  mfa_enabled?: boolean;
  date_joined: string;
  engineer_profile?: EngineerProfileSummary | null;
}

export interface SystemStatus {
  monitoring_mode: "SIMULATION" | "REAL";
  auto_resolve_on_recovery: boolean;
  business_timezone: string;
  integrations_configured: {
    slack: boolean;
    whatsapp: boolean;
    email: boolean;
  };
  version: string;
}

export interface TicketListItem {
  id: number;
  reference: string;
  title: string;
  category: number;
  category_name: string;
  department: number | null;
  department_name: string | null;
  affected_device: number | null;
  device_name: string | null;
  device_ip: string | null;
  requester: number | null;
  requester_name: string;
  assigned_engineer: number | null;
  assigned_engineer_name: string | null;
  priority: "P1" | "P2" | "P3" | "P4";
  suggested_priority: "P1" | "P2" | "P3" | "P4";
  priority_overridden: boolean;
  status: string;
  source: "USER_PORTAL" | "MONITORING_AUTO";
  assignment_attention_required: boolean;
  response_due_at: string | null;
  resolution_due_at: string | null;
  response_breached: boolean;
  resolution_breached: boolean;
  sla_paused_at: string | null;
  resolution_remaining_seconds: number | null;
  created_at: string;
  updated_at: string;
}

export interface TicketDetail extends TicketListItem {
  description: string;
  location: string;
  contact_info: string;
  perceived_severity: string;
  affected_users_count: number;
  business_impact: string;
  priority_rationale: string;
  first_response_at: string | null;
  response_warning_sent: boolean;
  resolution_warning_sent: boolean;
  resolved_at: string | null;
  closed_at: string | null;
  paused_business_minutes: number;
  correlated_incident_id: number | null;
  correlated_incident_status: string | null;
  comments: Array<{
    id: number;
    author: number | null;
    author_name: string;
    author_role: string;
    body: string;
    is_internal: boolean;
    created_at: string;
  }>;
  attachments: Array<{
    id: number;
    original_filename: string;
    content_type: string;
    file_size: number;
    uploaded_by_name: string | null;
    uploaded_at: string;
  }>;
  status_history: Array<{
    id: number;
    previous_status: string;
    new_status: string;
    notes: string;
    changed_by_name: string;
    changed_at: string;
  }>;
  assignment_history: Array<{
    id: number;
    previous_engineer_name: string | null;
    assigned_engineer_name: string | null;
    assigned_by_name: string;
    is_automatic: boolean;
    assignment_reason: string;
    score_breakdown: Record<string, unknown>;
    assigned_at: string;
  }>;
}

export interface NetworkDevice {
  id: number;
  name: string;
  hostname: string;
  ip_address: string;
  category: number;
  category_name: string;
  department: number | null;
  department_name: string | null;
  location: string;
  description: string;
  owner: number | null;
  owner_name: string | null;
  criticality: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
  expected_availability: string;
  status: "ONLINE" | "DEGRADED" | "OFFLINE" | "UNKNOWN" | "MAINTENANCE";
  last_checked_at: string | null;
  last_online_at: string | null;
  consecutive_failures: number;
  consecutive_successes: number;
  is_active: boolean;
  monitoring_config: {
    method: "SIMULATED" | "ICMP" | "TCP";
    interval_seconds: number;
    tcp_port: number | null;
    failure_threshold: number;
    recovery_threshold: number;
    latency_degraded_ms: number;
    packet_loss_degraded_pct: number;
    real_monitoring_allowed: boolean;
  };
}

export interface IncidentItem {
  id: number;
  device: number;
  device_name: string;
  device_ip: string;
  device_status: string;
  device_criticality: string;
  ticket_id: number | null;
  ticket_reference: string | null;
  ticket_priority: string | null;
  ticket_status: string | null;
  assigned_engineer_name: string | null;
  condition_type: string;
  status: "OPEN" | "RECOVERED" | "RESOLVED" | "CLOSED";
  failure_count: number;
  reopen_count: number;
  is_flapping: boolean;
  detected_at: string;
  recovered_at: string | null;
  resolved_at: string | null;
  auto_generated: boolean;
  summary: string;
}

export interface NotificationItem {
  id: number;
  event_type: string;
  title: string;
  message: string;
  severity: "INFO" | "WARNING" | "CRITICAL" | "SUCCESS";
  is_read: boolean;
  related_ticket: number | null;
  ticket_reference: string | null;
  related_device: number | null;
  device_name: string | null;
  related_incident: number | null;
  created_at: string;
}

export interface PaginatedResponse<T> {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
}
