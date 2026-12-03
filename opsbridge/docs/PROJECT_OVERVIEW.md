# Project Overview — OpsBridge

## 1. What Is OpsBridge?
**OpsBridge** is a unified IT Service Management (ITSM) and Infrastructure Network Monitoring platform designed for medium-sized corporate environments. It bridges the gap between **employee support requests** and **proactive network infrastructure monitoring** inside a single auditable platform.

## 2. The Problem It Solves
In many organizations, employee support tickets live in one disconnected helpdesk tool while infrastructure health alerts live in separate ping scripts or spreadsheets. As a result:
- Critical infrastructure outages are noticed only after dozens of employees call the helpdesk.
- Duplicate alerts or flapping devices flood engineers with noisy tickets.
- Tickets are manually cherry-picked or unevenly distributed across support staff.
- SLA targets, response times, and historical device uptime cannot be audited reliably.

OpsBridge solves this by connecting an automated monitoring engine directly to a priority-aware ticketing engine, weighted engineer allocator, SLA monitor, and centralized NOC operations dashboard.

## 3. Intended Users & Roles
1. **System Administrator (`ADMIN`)**: Configures devices, monitoring modes, IP allowlists, SLA targets, departments, user accounts, system settings, and reviews audit logs.
2. **IT Manager (`IT_MANAGER`)**: Monitors operations KPIs, oversees SLA compliance, manually reassigns/escalates tickets, reviews engineer workloads, and exports operational reports.
3. **IT Support Engineer (`ENGINEER`)**: Investigates assigned tickets and infrastructure incidents, logs public/internal troubleshooting notes, uploads diagnostic evidence, accepts/declines assignments, and resolves incidents.
4. **Employee / Requester (`EMPLOYEE`)**: Submits support tickets with optional device links and file attachments, tracks ticket progress, responds to engineer questions, and confirms closure or reopens unresolved issues.

## 4. Core Capabilities
- **9-State Helpdesk Ticketing**: Full lifecycle (`OPEN`, `ACKNOWLEDGED`, `ASSIGNED`, `IN_PROGRESS`, `PENDING_USER`, `PENDING_EXTERNAL`, `RESOLVED`, `CLOSED`, `REOPENED`) with atomic `OPS-YYYY-NNNNN` references.
- **Rule-Based Priority & Business-Hours SLA Engine**: Prevents blind requester priority spoofing; tracks response & resolution deadlines in configured business hours/working days with pause/resume support.
- **Weighted Engineer Allocation**: Scores eligible engineers on skill match, availability, and remaining capacity with row-level concurrency locks.
- **Safe-by-Default Network Monitoring**: Simulation Mode by default (`192.168.10.x` corporate lab) with an interactive Simulation Control Centre, plus isolated, allowlist-enforced ICMP and TCP adapters for authorized targets.
- **Automated Incident Correlation & Deduplication**: Converts consecutive threshold breaches into a single deduplicated incident + correlated ticket, accumulates evidence on repeated failures, and records recovery without silently closing tickets.
- **Multi-Channel Notifications & Reporting**: In-app notifications plus optional Slack, Twilio WhatsApp, and SMTP Email adapters with transparent `SENT`/`SIMULATED`/`FAILED` delivery logs, CSV/PDF reports, and an append-only AuditLog.

## 5. System Boundaries (Out of Scope for v1)
To stay focused on core ITSM, networking, and incident automation, OpsBridge v1 intentionally excludes remote desktop control, endpoint patch/antivirus management, full SIEM log ingestion, active subnet discovery/port scanning, vulnerability exploitation tools, Active Directory sync, and multi-tenant SaaS billing.
