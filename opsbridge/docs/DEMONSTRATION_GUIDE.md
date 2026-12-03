# Demonstration Guide — OpsBridge

> **Development-Only Demo Credentials** (created by `python manage.py seed_opsbridge`, password `OpsBridge@2026!`):
> - **System Admin:** `admin@opsbridge.local`
> - **IT Manager:** `manager@opsbridge.local`
> - **Network Support Engineer:** `net.eng@opsbridge.local`
> - **Systems Engineer:** `sys.eng@opsbridge.local`
> - **Hardware Engineer:** `hw.eng@opsbridge.local`
> - **Software Engineer:** `app.eng@opsbridge.local`
> - **Employee / Requester:** `alice.employee@opsbridge.local`

---

## Flagship Walkthrough: Main Router Outage (End-to-End Automation)

1. **Verify Baseline**:
   - Sign in as `admin@opsbridge.local` (`OpsBridge@2026!`).
   - Confirm the top navigation badge displays **`SIMULATION MODE`**.
   - Open **Operations Overview** (`/`): observe 8 registered devices (`Main Router 192.168.10.1` is `ONLINE`).
2. **Trigger Simulated Outage**:
   - Navigate to **Simulation Lab** (`/simulation`).
   - Click **Trigger Main Router Outage Demo** (or click **Offline** on Main Router and click **Run Monitoring Cycle Now** 3 times to cross `failure_threshold = 3`).
3. **Verify Automated Incident & Deduplication**:
   - Open **Incident Management** (`/incidents`): confirm a single `OPEN` incident was generated for `Main Router` with condition `OFFLINE`.
   - Click **Run Monitoring Cycle Now** again: confirm `failure_count` and `IncidentEvidence` increase, while **zero duplicate tickets** are created.
4. **Inspect Correlated Ticket & Engineer Allocation**:
   - Click the `OPS-2026-xxxxx` link to open **Ticket Details**.
   - Verify:
     - Priority is **`P1`** (Critical core router outage).
     - Assigned Engineer is **`David Okafor`** (Networking specialisation + highest skill match).
     - **Assignment Log** shows the transparent scoring breakdown.
5. **Inspect Notifications & Delivery Logs**:
   - Open **Notification Centre** (`/notifications`) -> **Delivery Logs** tab.
   - Verify in-app alerts (`SENT`) and Slack/WhatsApp/Email logs (`SIMULATED` when external credentials are not configured, or `SENT` when configured).
6. **Simulate Device Recovery**:
   - Return to **Simulation Lab**, click **Restore** on Main Router, and click **Run Monitoring Cycle Now** once more (to reach `recovery_threshold = 2`).
   - Observe the incident moves to **`RECOVERED`** with `recovered_at` populated, while the ticket stays open for engineer verification.
7. **Resolve, Report & Audit**:
   - Transition the ticket to **`RESOLVED`**, confirming the correlated incident syncs to **`RESOLVED`**.
   - Inspect **Reports & Analytics** (`/reports`) and export CSV/PDF; inspect **Audit Logs** (`/audit-logs`) for the complete trail.
   - Click **Reset Lab** in Simulation Lab to restore a clean demonstration baseline.
