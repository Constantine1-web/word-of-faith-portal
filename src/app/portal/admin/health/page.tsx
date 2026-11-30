import { redirect } from "next/navigation";
import { requireCapability } from "@/lib/authz";
import { getIntegrationHealthReport } from "@/app/actions/systemHealth";
import SystemHealthClient from "./SystemHealthClient";

export const dynamic = "force-dynamic";

export default async function AdminIntegrationHealthPage() {
  try {
    await requireCapability(["VIEW_AUDIT", "MANAGE_SYSTEM"]);
  } catch {
    redirect("/portal/unauthorized?zone=health");
  }

  const initial = await getIntegrationHealthReport();

  return (
    <div>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: "1.75rem",
          borderBottom: "2px solid var(--border-primary)",
          paddingBottom: "1rem",
          flexWrap: "wrap",
          gap: "1rem",
        }}
      >
        <div>
          <h1 style={{ color: "var(--text-heading)", margin: 0, fontSize: "1.75rem" }}>
            Ecosystem Integration &amp; System Health Console
          </h1>
          <p style={{ color: "var(--text-secondary)", margin: "0.25rem 0 0 0", fontSize: "0.95rem" }}>
            Monitor transactional outbox events, email delivery retries, CBT reaper telemetry, and cross-module consistency checks.
          </p>
        </div>
      </div>

      <SystemHealthClient
        initialReport={initial.success ? initial.report : null}
        initialError={initial.success ? "" : initial.error || "Failed to load telemetry."}
      />
    </div>
  );
}
