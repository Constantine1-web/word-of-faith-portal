# Incident & Ticketing Workflow — OpsBridge

## 1. End-to-End Flow

```mermaid
flowchart LR
    M["Monitoring Probe\n(Simulation / ICMP / TCP)"] -->|"Fails >= failure_threshold"| INC["IncidentService\n(Partial Unique Active Guard)"]
    INC -->|"New Outage"| TKT["TicketLifecycleService\nOPS-YYYY-NNNNN + PriorityEngine + SLAEngine"]
    INC -->|"Existing Active Incident"| EV["Append IncidentEvidence\n(Zero Duplicate Tickets)"]
    TKT --> ASG["AssignmentService\n(Weighted Score + Row Lock)"]
    ASG --> NTF["NotificationService\n(In-App + Slack/WhatsApp/Email/Mock)"]
    M -->|"Healthy >= recovery_threshold"| REC["Incident -> RECOVERED\nNotify Engineer (No Silent Close)"]
    REC -->|"Engineer Verifies & Resolves"| RES["Ticket & Incident -> RESOLVED"]
```

## 2. Ticket Creation & Priority Engine
1. Employee submits a ticket (or Monitoring generates one automatically).
2. `TicketSequence` generates a unique concurrency-safe reference (`OPS-YYYY-00001`).
3. `PriorityEngine.calculate()` evaluates:
   - Business impact (`INDIVIDUAL`, `TEAM`, `DEPARTMENT`, `ORGANIZATION`)
   - Affected users count
   - Linked device criticality (`CRITICAL`, `HIGH`, `MEDIUM`, `LOW`) and live status
   - Category base score & monitoring confirmation
   - User-perceived severity (bounded so an employee cannot unilaterally force P1 for a single workstation issue)
4. Authorized Managers/Admins can override priority with an audited rationale; SLA deadlines recalculate automatically.

## 3. Business-Hours SLA Calculation & Pause/Resume
Default demonstration SLA targets:

| Priority | Initial Response Target | Resolution Target | Warning Threshold |
|---|---:|---:|---:|
| **P1 (Critical)** | 15 business minutes | 4 business hours (240m) | 75% elapsed |
| **P2 (High)** | 30 business minutes | 8 business hours (480m) | 75% elapsed |
| **P3 (Medium)** | 4 business hours (240m) | 2 working days (1,080m) | 75% elapsed |
| **P4 (Low)** | 1 working day (540m) | 5 working days (2,700m) | 75% elapsed |

- Deadlines are computed in the configured IANA timezone (`SystemSetting.business_timezone`), working hours (`08:00–17:00`), and working days (`Mon–Fri`). After-hours tickets clamp forward to the next business-day start.
- Entering `PENDING_USER` or `PENDING_EXTERNAL` pauses the SLA clock and freezes remaining business minutes; returning to `IN_PROGRESS` resumes deadlines cleanly.
- Celery Beat scans open unpaused tickets every 60 seconds for approaching-SLA warnings and breaches.

## 4. Weighted Engineer Assignment Algorithm
`AssignmentService.auto_assign_ticket()` locks eligible `EngineerProfile` rows (`availability IN (AVAILABLE, BUSY)` and `active_workload < max_workload`) in deterministic ID order and scores each candidate:
$$\text{Score} = w_{\text{skill}} \cdot S_{\text{skill}} + w_{\text{avail}} \cdot S_{\text{avail}} + w_{\text{workload}} \cdot S_{\text{workload}}$$
- Default weights: `skill = 0.50`, `availability = 0.25`, `workload = 0.25`.
- Exact skill match scores `0.68–1.00` based on proficiency (`1–5`), matching specialisation scores `0.55`, otherwise `0.10`.
- If no engineer is available or all are at capacity, the ticket remains in the unassigned queue (`assignment_attention_required=True`) and IT Managers are notified.

## 5. Incident Deduplication & Recovery Policy
- A database partial unique constraint (`uniq_active_incident_per_device`) ensures at most one active (`OPEN` or `RECOVERED`) incident per device.
- Repeated failures append `IncidentEvidence` and increment `failure_count` without spawning duplicate tickets.
- If a `DEGRADED` device deteriorates to `OFFLINE`, the existing incident escalates in-place and upgrades the correlated ticket's priority.
- When a device passes `recovery_threshold` healthy checks, the incident transitions to `RECOVERED` and notifies the engineer—**never silently closing the ticket** unless an administrator explicitly enables `auto_resolve_on_recovery`.
