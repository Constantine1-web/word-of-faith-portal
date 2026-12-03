# Database Design — OpsBridge

## 1. Entity Relationship Diagram

```mermaid
erDiagram
    UserRole ||--o{ User : assigns_role
    Department ||--o{ User : employs
    User ||--o| EngineerProfile : extends
    EngineerProfile ||--o{ EngineerSkill : possesses
    Skill ||--o{ EngineerSkill : categorizes

    Department ||--o{ NetworkDevice : owns
    DeviceCategory ||--o{ NetworkDevice : classifies
    User ||--o{ NetworkDevice : owner
    NetworkDevice ||--|| DeviceMonitoringConfiguration : configured_by
    NetworkDevice ||--o| SimulationDeviceState : lab_state
    NetworkDevice ||--o{ MonitoringCheck : produces
    NetworkDevice ||--o{ DeviceStatusHistory : logs

    TicketCategory ||--o{ Ticket : categorizes
    Department ||--o{ Ticket : impacted_dept
    NetworkDevice ||--o{ Ticket : affected_device
    User ||--o{ Ticket : requester
    User ||--o{ Ticket : assigned_engineer
    Ticket ||--o{ TicketComment : contains
    Ticket ||--o{ TicketAttachment : attaches
    Ticket ||--o{ TicketStatusHistory : tracks
    Ticket ||--o{ TicketAssignmentHistory : records

    NetworkDevice ||--o{ Incident : experiences
    Ticket ||--o| Incident : correlates
    Incident ||--o{ IncidentEvidence : supported_by
    MonitoringCheck ||--o{ IncidentEvidence : cited_in

    User ||--o{ Notification : receives
    Notification ||--o{ NotificationDeliveryLog : tracks_delivery
    User ||--o{ AuditLog : performs
```

## 2. Core Tables, Constraints & Indexes

| Table | Primary Key | Key Foreign Keys | Important Constraints & Indexes |
|---|---|---|---|
| `accounts_user` | `id` | `role_id` (`PROTECT`), `department_id` (`SET_NULL`) | Unique normalized lowercase `email`; indexes on `(email)`, `(role, is_active)` |
| `accounts_engineerprofile` | `id` | `user_id` (`OneToOne`, `CASCADE`) | `active_workload >= 0`, `max_workload` `1..50`, index on `availability` |
| `accounts_engineerskill` | `id` | `engineer_id`, `skill_id` (`CASCADE`) | Unique constraint `uniq_engineer_skill` on `(engineer, skill)` |
| `inventory_networkdevice` | `id` | `category_id` (`PROTECT`), `department_id`, `owner_id` | Unique lowercase `hostname`, unique canonical `ip_address`, indexes on `(status, is_active)` & `(criticality, status)` |
| `inventory_devicemonitoringconfiguration` | `id` | `device_id` (`OneToOne`, `CASCADE`) | Validates `tcp_port` (`1..65535`) required when `method = TCP` |
| `ticketing_ticketsequence` | `year` | — | Dedicated yearly counter row locked via `select_for_update()` for gap-safe `OPS-YYYY-NNNNN` |
| `ticketing_ticket` | `id` | `category_id`, `department_id`, `affected_device_id`, `requester_id`, `assigned_engineer_id` | Unique `reference`; indexes on `(status, priority)`, `(assigned_engineer, status)`, `(sla_paused_at, status)`, `(requester, -created_at)`, `(resolved_at)` |
| `monitoring_monitoringcheck` | `id` | `device_id` (`CASCADE`) | Composite index `(device, -checked_at)` + index on `checked_at` for fast 24h trend & retention pruning |
| `monitoring_monitoringallowlist` | `id` | `created_by_id` (`SET_NULL`) | Unique canonicalized CIDR string validated via Python `ipaddress.ip_network` |
| `incidents_incident` | `id` | `device_id` (`CASCADE`), `ticket_id` (`OneToOne`, `SET_NULL`) | Partial unique constraint `uniq_active_incident_per_device` on `(device)` where `status IN ('OPEN', 'RECOVERED')`; index `(device, -detected_at)` |
| `notifications_notification` | `id` | `recipient_id`, `related_ticket_id`, `related_device_id`, `related_incident_id` | Composite index `(recipient, is_read, -created_at)` |
| `audit_auditlog` | `id` | `actor_id` (`SET_NULL`) | Append-only enforced at ORM `Model.save()`/`delete()` and `QuerySet.update()`/`delete()`; indexes on `(resource_type, resource_id)` and `(-created_at)` |

## 3. Cross-Database Design (PostgreSQL 16 & SQLite WAL)
All models use standard Django relational fields (`JSONField`, `GenericIPAddressField`, standard B-tree `models.Index`, and `UniqueConstraint` with `Q(...)` conditions) rather than vendor-locked `django.contrib.postgres` fields. Canonical IP/email normalization runs in `clean()`/`save()` so uniqueness constraints behave identically across PostgreSQL 16 in Docker and SQLite WAL during local Windows development.
