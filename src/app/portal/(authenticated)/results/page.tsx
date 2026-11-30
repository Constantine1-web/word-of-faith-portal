"use client";

import { Suspense, useEffect, useState } from "react";
import { verifyScratchCard } from "@/app/actions/scratchCards";
import { getTerms } from "@/app/actions/terms";
import { getActorWardsListAction } from "@/app/actions/payments";
import { escapeHtml } from "@/lib/html-escape";
import { formatExamScoreForReport } from "@/lib/hybrid-scoring";
import { remarkForGrade, WAEC_GRADING_LEGEND_TEXT } from "@/lib/grading";
import { useSearchParams } from "next/navigation";
import {
  FiPrinter,
  FiDownload,
  FiCheckCircle,
  FiAward,
  FiArrowLeft,
  FiKey,
  FiUsers,
} from "react-icons/fi";

function deriveRemark(
  grade: string,
  existingRemark?: string | null,
  level?: string | null
): string {
  return remarkForGrade(grade, existingRemark, level);
}

function ResultsPageInner() {
  const searchParams = useSearchParams();
  const initialStudentParam = searchParams.get("studentId");

  const [wards, setWards] = useState<
    Array<{
      studentId: number;
      admissionNo: string;
      fullName: string;
      className: string;
    }>
  >([]);
  const [selectedStudentId, setSelectedStudentId] = useState<number | undefined>(() => {
    const n = Number(initialStudentParam);
    return Number.isInteger(n) && n > 0 ? n : undefined;
  });

  const [terms, setTerms] = useState<
    Array<{ TermID: number; SessionName: string; TermName: string; IsActive: boolean }>
  >([]);
  const [pin, setPin] = useState("");
  const [termId, setTermId] = useState(1);
  const [resultData, setResultData] = useState<any>(null);
  const [showHybridBreakdown, setShowHybridBreakdown] = useState(true);
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let active = true;
    async function loadMeta() {
      const [termsRes, wardsRes] = await Promise.all([
        getTerms(),
        getActorWardsListAction(),
      ]);
      if (!active) return;

      if (termsRes.success && Array.isArray(termsRes.terms) && termsRes.terms.length > 0) {
        setTerms(termsRes.terms);
        const activeTerm = termsRes.terms.find((t: any) => t.IsActive) || termsRes.terms[0];
        if (activeTerm?.TermID) {
          setTermId(activeTerm.TermID);
        }
      }

      if (wardsRes.success && Array.isArray(wardsRes.wards) && wardsRes.wards.length > 0) {
        setWards(wardsRes.wards);
        setSelectedStudentId((prev) => prev || wardsRes.wards[0].studentId);
      }
    }
    loadMeta();
    return () => {
      active = false;
    };
  }, []);

  const handleCheckResult = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setStatus("Verifying Scratch Card PIN...");
    const res = await verifyScratchCard(
      pin.trim(),
      termId,
      undefined,
      false,
      selectedStudentId
    );

    if (res.success) {
      setResultData(res.data);
      setStatus(res.message || "Success");
    } else {
      setStatus(`Error: ${res.error}`);
    }
    setLoading(false);
  };

  const resultsList: any[] = resultData?.results || [];
  const completedResults = resultsList.filter(
    (r) =>
      r.ExamResultStatus !== "PENDING" &&
      r.ExamResultStatus !== "PARTIALLY_MARKED" &&
      r.Grade !== "INC"
  );
  const totalObtained = completedResults.reduce((acc, r) => acc + Number(r.TotalScore || 0), 0);
  const maxPossible = completedResults.length * 100;
  const averagePct =
    completedResults.length > 0
      ? Number((totalObtained / completedResults.length).toFixed(1))
      : 0;

  const studentFullName =
    resultData?.student?.PreferredName ||
    `${resultData?.student?.FirstName || ""} ${resultData?.student?.LastName || ""}`.trim() ||
    resultData?.student?.User?.FullName ||
    resultData?.student?.User?.Email?.split("@")[0]?.toUpperCase() ||
    "Student";

  const formMasterRemark =
    resultData?.formMasterReport?.FormMasterRemark?.trim() || "No remark recorded yet.";

  const principalRemark =
    resultData?.formMasterReport?.PrincipalRemark?.trim() || "No remark recorded yet.";

  let parsedAffective: Record<string, number> = {
    punctuality: 5,
    neatness: 5,
    politeness: 5,
    attentiveness: 4,
    selfControl: 5,
  };
  let parsedPsychomotor: Record<string, number> = {
    handwriting: 4,
    sports: 5,
    verbalFluency: 4,
    laboratorySkills: 4,
  };

  if (resultData?.formMasterReport?.AffectiveTraits) {
    try {
      parsedAffective = JSON.parse(resultData.formMasterReport.AffectiveTraits);
    } catch {}
  }
  if (resultData?.formMasterReport?.PsychomotorTraits) {
    try {
      parsedPsychomotor = JSON.parse(resultData.formMasterReport.PsychomotorTraits);
    } catch {}
  }

  const attendanceLabel = resultData?.attendanceSummary?.totalRecordedDays
    ? `${resultData.attendanceSummary.presentDays} / ${resultData.attendanceSummary.totalRecordedDays} Days Present`
    : "Cleared";

  const handlePrintOfficialReportCard = () => {
    if (!resultData) return;
    const win = window.open("", "_blank", "width=900,height=1050");
    if (!win) {
      window.print();
      return;
    }

    const rowsHtml = resultsList
      .map((res: any, idx: number) => {
        const examFmt = formatExamScoreForReport(res, showHybridBreakdown);
        const examCell = examFmt.breakdownText
          ? `${escapeHtml(examFmt.primaryText)}<div style="font-size:10px;color:#475569;margin-top:2px;">${escapeHtml(examFmt.breakdownText)}</div>`
          : escapeHtml(examFmt.primaryText);
        const totalCell = examFmt.isIncomplete ? "Pending" : escapeHtml(res.TotalScore);
        const gradeCell = examFmt.isIncomplete ? "INC" : escapeHtml(res.Grade);
        return `
        <tr>
          <td style="text-align: center;">${idx + 1}</td>
          <td><strong>${escapeHtml(res.Subject?.SubjectName || `Subject ${res.SubjectID}`)}</strong></td>
          <td style="text-align: center;">${escapeHtml(res.CAScore)}</td>
          <td style="text-align: center;">${examCell}</td>
          <td style="text-align: center; font-weight: 800;">${totalCell}</td>
          <td style="text-align: center; font-weight: 800; color: ${
            examFmt.isIncomplete ? "#b45309" : res.Grade === "F" || res.Grade === "F9" ? "#dc2626" : "#15803d"
          };">${gradeCell}</td>
          <td>${escapeHtml(examFmt.isIncomplete ? "Pending Exam Component" : deriveRemark(res.Grade, res.Remark, resultData.student?.Class?.Level))}</td>
        </tr>`;
      })
      .join("");

    const affectiveHtml = Object.entries(parsedAffective)
      .map(
        ([k, v]) =>
          `<span style="display:inline-block;margin-right:10px;margin-bottom:4px;background:#fff;border:1px solid #cbd5e1;padding:3px 8px;border-radius:4px;font-size:11.5px;"><strong style="text-transform:capitalize;">${escapeHtml(k)}:</strong> ${escapeHtml(v)}/5</span>`
      )
      .join("");

    const psychomotorHtml = Object.entries(parsedPsychomotor)
      .map(
        ([k, v]) =>
          `<span style="display:inline-block;margin-right:10px;margin-bottom:4px;background:#fff;border:1px solid #86efac;padding:3px 8px;border-radius:4px;font-size:11.5px;"><strong style="text-transform:capitalize;">${escapeHtml(k)}:</strong> ${escapeHtml(v)}/5</span>`
      )
      .join("");

    const safeAdmissionNo = escapeHtml(resultData.student?.AdmissionNo || "Student");
    const safeTermName = escapeHtml(resultData.term?.TermName || "Current Term");
    const safeSessionName = escapeHtml(resultData.term?.SessionName || "Active Session");
    const safeStudentName = escapeHtml(studentFullName);
    const safeClass = escapeHtml(
      `${resultData.student?.Class?.ClassName || "—"} (${resultData.student?.Class?.Level || "Secondary"})`
    );
    const safeAttendance = escapeHtml(attendanceLabel);
    const safeClassTeacherRemark = escapeHtml(formMasterRemark);
    const safePrincipalRemark = escapeHtml(principalRemark);
    const snapshotVersionLabel = resultData.reportCardSnapshot?.version
      ? ` • Snapshot v${escapeHtml(String(resultData.reportCardSnapshot.version))}`
      : "";

    win.document.write(`
      <!DOCTYPE html>
      <html>
        <head>
          <title>Terminal Report Card - ${safeAdmissionNo}</title>
          <style>
            @page { size: A4 portrait; margin: 12mm; }
            @media print {
              body { padding: 0; background: #fff; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
              .sheet { max-width: 100%; border-width: 1.5px; box-shadow: none; }
              thead { display: table-header-group; }
              tr, .traits-grid, .remarks-box, .footer-sigs { page-break-inside: avoid; break-inside: avoid; }
            }
            body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; color: #0f172a; padding: 24px; background: #fff; }
            .sheet { max-width: 820px; margin: 0 auto; border: 2px solid #0A2540; border-radius: 12px; padding: 28px; }
            .header { text-align: center; border-bottom: 3px double #16a34a; padding-bottom: 14px; margin-bottom: 18px; }
            .school-name { font-size: 24px; font-weight: 800; color: #0A2540; text-transform: uppercase; margin: 0; }
            .school-motto { font-size: 12px; color: #15803d; font-weight: 700; margin: 4px 0 0 0; text-transform: uppercase; letter-spacing: 0.8px; }
            .badge { display: inline-block; margin-top: 10px; background: #0A2540; color: #fff; padding: 5px 18px; border-radius: 999px; font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: 1px; }
            .bio-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; background: #f8fafc; padding: 14px 18px; border-radius: 8px; border: 1px solid #cbd5e1; margin-bottom: 18px; font-size: 13px; }
            .bio-item strong { display: block; font-size: 10.5px; text-transform: uppercase; color: #64748b; margin-bottom: 2px; }
            table { width: 100%; border-collapse: collapse; margin-bottom: 18px; font-size: 13px; }
            th { background: #0A2540; color: #fff; padding: 10px 8px; text-transform: uppercase; font-size: 11px; text-align: left; }
            td { padding: 10px 8px; border-bottom: 1px solid #cbd5e1; }
            tr:nth-child(even) td { background: #f8fafc; }
            .traits-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 16px; }
            .traits-card { background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px 14px; font-size: 12px; }
            .remarks-box { background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; padding: 14px 18px; margin-bottom: 18px; font-size: 13px; }
            .remarks-box div { margin-bottom: 8px; }
            .footer-sigs { display: flex; justify-content: space-between; margin-top: 28px; padding-top: 16px; border-top: 1px dashed #94a3b8; font-size: 12px; color: #475569; }
          </style>
        </head>
        <body>
          <div class="sheet">
            <div class="header">
              <h1 class="school-name">Word of Faith Group of Schools</h1>
              <p class="school-motto">Academic Excellence &amp; Godly Character • Official Terminal Report Sheet</p>
              <span class="badge">${safeTermName} (${safeSessionName})${snapshotVersionLabel}</span>
            </div>
            <div class="bio-grid">
              <div class="bio-item"><strong>Student Name</strong>${safeStudentName}</div>
              <div class="bio-item"><strong>Admission Number</strong>${safeAdmissionNo}</div>
              <div class="bio-item"><strong>Class / Level</strong>${safeClass}</div>
              <div class="bio-item"><strong>Total Marks Obtained</strong>${totalObtained} / ${maxPossible}</div>
              <div class="bio-item"><strong>Terminal Average</strong>${averagePct}%</div>
              <div class="bio-item"><strong>Term Attendance</strong>${safeAttendance}</div>
            </div>
            <table>
              <thead>
                <tr>
                  <th style="text-align: center; width: 40px;">S/N</th>
                  <th>Subject</th>
                  <th style="text-align: center;">CA (40)</th>
                  <th style="text-align: center;">Exam (60)</th>
                  <th style="text-align: center;">Total (100)</th>
                  <th style="text-align: center;">Grade</th>
                  <th>Remark</th>
                </tr>
              </thead>
              <tbody>
                ${rowsHtml}
              </tbody>
            </table>
            <div class="traits-grid">
              <div class="traits-card">
                <div style="font-weight: 800; color: #0A2540; margin-bottom: 6px; text-transform: uppercase; font-size: 11px;">Affective &amp; Behavioral Domain (1–5)</div>
                ${affectiveHtml}
              </div>
              <div class="traits-card">
                <div style="font-weight: 800; color: #15803d; margin-bottom: 6px; text-transform: uppercase; font-size: 11px;">Psychomotor &amp; Practical Skills (1–5)</div>
                ${psychomotorHtml}
              </div>
            </div>
            <div class="remarks-box">
              <div><strong>Class Teacher's Remark:</strong> ${safeClassTeacherRemark}</div>
              <div style="margin-bottom: 0;"><strong>Principal's Official Remark:</strong> ${safePrincipalRemark}</div>
            </div>
            <div style="font-size: 11px; color: #64748b;">
              <strong>Grading Scale:</strong> ${escapeHtml(WAEC_GRADING_LEGEND_TEXT)}
            </div>
            <div class="footer-sigs">
              <div><strong>Class Teacher's Signature:</strong> Signed &amp; Verified</div>
              <div><strong>Date Issued:</strong> ${escapeHtml(new Date().toLocaleDateString("en-NG", { day: "2-digit", month: "long", year: "numeric" }))}</div>
              <div><strong>Principal's Stamp &amp; Signature:</strong> Approved</div>
            </div>
          </div>
          <script>window.onload = function() { window.print(); };</script>
        </body>
      </html>
    `);
    win.document.close();
  };

  return (
    <div style={{ padding: "clamp(1rem, 2.5vw, 2rem)" }}>
      <h1 style={{ color: "var(--color-navy-blue)", marginBottom: "0.5rem" }}>Academic Results Checker</h1>
      <p style={{ color: "var(--color-gray-500)", marginBottom: "2rem" }}>
        Verify your 12-digit Scratch Card PIN to view your official WAEC/SSCE &amp; Primary grade sheets.
      </p>

      <div style={{ background: "var(--color-white)", padding: "clamp(1.25rem, 3vw, 2.5rem)", borderRadius: "var(--radius-lg)", boxShadow: "var(--shadow-sm)" }}>
        {!resultData ? (
          <div style={{ maxWidth: "460px", margin: "0 auto", textAlign: "center" }}>
            <div style={{ width: "64px", height: "64px", borderRadius: "50%", background: "rgba(21, 128, 61, 0.1)", color: "var(--color-primary-green)", display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 1.25rem auto" }}>
              <FiKey size={28} />
            </div>
            <h2 style={{ color: "var(--color-navy-blue)", marginBottom: "0.5rem", fontSize: "1.4rem" }}>
              Scratch Card Authentication
            </h2>
            <p style={{ marginBottom: "1.5rem", color: "var(--color-gray-800)" }}>
              Enter your valid Scratch Card PIN to unlock and download your official terminal report sheet.
            </p>

            <form onSubmit={handleCheckResult} style={{ display: "flex", flexDirection: "column", gap: "1rem", maxWidth: "420px", margin: "0 auto", textAlign: "left" }}>
              {wards.length > 1 && (
                <div>
                  <label style={{ display: "flex", alignItems: "center", gap: "0.4rem", marginBottom: "0.5rem", fontWeight: "bold", color: "var(--color-gray-900)" }}>
                    <FiUsers size={15} /> Select Student / Ward
                  </label>
                  <select
                    value={selectedStudentId ?? ""}
                    onChange={(e) => setSelectedStudentId(Number(e.target.value))}
                    style={{ width: "100%", padding: "0.75rem", borderRadius: "var(--radius-sm)", border: "1px solid var(--color-gray-200)", background: "var(--color-gray-50)", color: "var(--color-gray-900)" }}
                  >
                    {wards.map((w) => (
                      <option key={w.studentId} value={w.studentId}>
                        {w.fullName} — {w.className} ({w.admissionNo})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label style={{ display: "block", marginBottom: "0.5rem", fontWeight: "bold", color: "var(--color-gray-900)" }}>
                  Academic Term
                </label>
                <select
                  value={termId}
                  onChange={(e) => setTermId(parseInt(e.target.value, 10))}
                  style={{ width: "100%", padding: "0.75rem", borderRadius: "var(--radius-sm)", border: "1px solid var(--color-gray-200)", background: "var(--color-gray-50)", color: "var(--color-gray-900)" }}
                >
                  {terms.length > 0 ? (
                    terms.map((t) => (
                      <option key={t.TermID} value={t.TermID}>
                        {t.TermName} ({t.SessionName}){t.IsActive ? " — Active" : ""}
                      </option>
                    ))
                  ) : (
                    <>
                      <option value={1}>First Term</option>
                      <option value={2}>Second Term</option>
                      <option value={3}>Third Term</option>
                    </>
                  )}
                </select>
              </div>
              <div>
                <label style={{ display: "block", marginBottom: "0.5rem", fontWeight: "bold", color: "var(--color-gray-900)" }}>
                  Scratch Card PIN
                </label>
                <input
                  type="text"
                  placeholder="e.g. 12-Digit PIN"
                  value={pin}
                  onChange={(e) => setPin(e.target.value)}
                  style={{
                    width: "100%",
                    padding: "0.75rem",
                    borderRadius: "var(--radius-sm)",
                    border: "1px solid var(--color-gray-200)",
                    letterSpacing: "1.5px",
                    textAlign: "center",
                    fontSize: "1.05rem",
                    fontWeight: 700,
                    background: "var(--color-gray-50)",
                    color: "var(--color-gray-900)",
                  }}
                  maxLength={24}
                  required
                />
              </div>
              <button
                type="submit"
                disabled={loading}
                className="btn btn-primary"
                style={{ marginTop: "0.75rem", width: "100%" }}
              >
                {loading ? "Verifying PIN..." : "Access Terminal Report Card"}
              </button>
              {status && (
                <p
                  style={{
                    marginTop: "0.75rem",
                    textAlign: "center",
                    color: status.includes("Error") ? "var(--status-error-text)" : "var(--status-success-text)",
                    fontWeight: 600,
                    fontSize: "0.9rem",
                  }}
                >
                  {status}
                </p>
              )}
            </form>
          </div>
        ) : (
          <div>
            {/* Top Action Bar */}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "0.75rem", marginBottom: "1.5rem" }}>
              <button
                type="button"
                onClick={() => {
                  setResultData(null);
                  setStatus("");
                  setPin("");
                }}
                style={{
                  padding: "0.5rem 0.95rem",
                  background: "var(--surface-subtle)",
                  border: "1px solid var(--color-gray-300)",
                  borderRadius: "8px",
                  cursor: "pointer",
                  fontWeight: 700,
                  color: "var(--color-gray-900)",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "0.4rem",
                }}
              >
                <FiArrowLeft /> Check Another Term
              </button>

              <div style={{ display: "flex", gap: "0.6rem", flexWrap: "wrap" }}>
                <button
                  type="button"
                  onClick={handlePrintOfficialReportCard}
                  style={{
                    background: "linear-gradient(135deg, #15803d, #14532d)",
                    color: "#ffffff",
                    border: "none",
                    borderRadius: "8px",
                    padding: "0.55rem 1.1rem",
                    fontWeight: 700,
                    fontSize: "0.86rem",
                    cursor: "pointer",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "0.45rem",
                  }}
                >
                  <FiDownload /> Download / Print Official Report Card (PDF)
                </button>
              </div>
            </div>

            {/* Official Report Sheet Header */}
            <div style={{ textAlign: "center", marginBottom: "1.75rem", borderBottom: "3px double var(--color-primary-green)", paddingBottom: "1.25rem" }}>
              <div style={{ fontSize: "0.78rem", fontWeight: 800, color: "var(--color-primary-green)", textTransform: "uppercase", letterSpacing: "1px" }}>
                Word of Faith Group of Schools
              </div>
              <h2 style={{ color: "var(--color-navy-blue)", fontSize: "1.65rem", margin: "0.25rem 0" }}>
                Official Terminal Report Card
              </h2>
              <span
                style={{
                  display: "inline-block",
                  background: "var(--surface-table-head)",
                  color: "var(--text-table-head)",
                  padding: "0.28rem 0.95rem",
                  borderRadius: "999px",
                  fontSize: "0.78rem",
                  fontWeight: 700,
                }}
              >
                {resultData.term?.TermName || "Active Term"} • {resultData.term?.SessionName || "Current Session"}
                {resultData.reportCardSnapshot?.version ? ` • Snapshot v${resultData.reportCardSnapshot.version}` : ""}
              </span>
            </div>

            {/* Student Bio & Summary KPI Strip */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 165px), 1fr))",
                gap: "0.85rem",
                background: "var(--surface-subtle)",
                padding: "1.1rem 1.25rem",
                borderRadius: "10px",
                border: "1px solid var(--color-gray-200)",
                marginBottom: "1.5rem",
                fontSize: "0.88rem",
              }}
            >
              <div>
                <div style={{ fontSize: "0.72rem", color: "var(--color-gray-500)", fontWeight: 700, textTransform: "uppercase" }}>Student Name</div>
                <div style={{ fontWeight: 800, color: "var(--color-gray-900)", marginTop: "0.15rem" }}>{studentFullName}</div>
              </div>
              <div>
                <div style={{ fontSize: "0.72rem", color: "var(--color-gray-500)", fontWeight: 700, textTransform: "uppercase" }}>WOFS Student ID</div>
                <div style={{ fontWeight: 800, color: "var(--color-gray-900)", marginTop: "0.15rem" }}>{resultData.student?.AdmissionNo}</div>
              </div>
              <div>
                <div style={{ fontSize: "0.72rem", color: "var(--color-gray-500)", fontWeight: 700, textTransform: "uppercase" }}>Class / Level</div>
                <div style={{ fontWeight: 800, color: "var(--color-gray-900)", marginTop: "0.15rem" }}>
                  {resultData.student?.Class?.ClassName} ({resultData.student?.Class?.Level || "Secondary"})
                </div>
              </div>
              <div>
                <div style={{ fontSize: "0.72rem", color: "var(--color-gray-500)", fontWeight: 700, textTransform: "uppercase" }}>Total Score</div>
                <div style={{ fontWeight: 800, color: "var(--color-gray-900)", marginTop: "0.15rem" }}>
                  {totalObtained} / {maxPossible}
                </div>
              </div>
              <div>
                <div style={{ fontSize: "0.72rem", color: "var(--color-gray-500)", fontWeight: 700, textTransform: "uppercase" }}>Term Attendance</div>
                <div style={{ fontWeight: 800, color: "var(--color-gray-900)", marginTop: "0.15rem" }}>{attendanceLabel}</div>
              </div>
              <div>
                <div style={{ fontSize: "0.72rem", color: "var(--badge-success-text)", fontWeight: 700, textTransform: "uppercase" }}>Terminal Average</div>
                <div style={{ fontWeight: 800, color: "var(--badge-success-text)", fontSize: "1.05rem", marginTop: "0.1rem", display: "flex", alignItems: "center", gap: "0.3rem" }}>
                  <FiAward /> {averagePct}%
                </div>
              </div>
            </div>

            {/* Subject Breakdown Table */}
            <div className="table-scroll">
              {resultsList.some(
                (r: any) => r.ExamCbtTenths !== null && r.ExamCbtTenths !== undefined
              ) && (
                <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: "0.5rem" }}>
                  <label style={{ fontSize: "0.8rem", fontWeight: 600, color: "var(--text-secondary)", display: "inline-flex", alignItems: "center", gap: "0.4rem", cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={showHybridBreakdown}
                      onChange={(e) => setShowHybridBreakdown(e.target.checked)}
                    />
                    Show CBT + Theory breakdown on screen &amp; print
                  </label>
                </div>
              )}
              <table style={{ width: "100%", borderCollapse: "collapse", color: "var(--color-gray-900)", minWidth: "580px" }}>
                <thead>
                  <tr style={{ background: "var(--surface-table-head)", color: "var(--text-table-head)" }}>
                    <th style={{ padding: "0.85rem", textAlign: "left", fontSize: "0.8rem", textTransform: "uppercase" }}>Subject</th>
                    <th style={{ padding: "0.85rem", textAlign: "center", fontSize: "0.8rem", textTransform: "uppercase" }}>CA (40)</th>
                    <th style={{ padding: "0.85rem", textAlign: "center", fontSize: "0.8rem", textTransform: "uppercase" }}>Exam (60)</th>
                    <th style={{ padding: "0.85rem", textAlign: "center", fontSize: "0.8rem", textTransform: "uppercase" }}>Total (100)</th>
                    <th style={{ padding: "0.85rem", textAlign: "center", fontSize: "0.8rem", textTransform: "uppercase" }}>Grade</th>
                    <th style={{ padding: "0.85rem", textAlign: "left", fontSize: "0.8rem", textTransform: "uppercase" }}>Remark</th>
                  </tr>
                </thead>
                <tbody>
                  {resultsList.length > 0 ? (
                    resultsList.map((res: any, idx: number) => {
                      const examFmt = formatExamScoreForReport(res, showHybridBreakdown);
                      return (
                        <tr key={idx} style={{ borderBottom: "1px solid var(--color-gray-200)", background: idx % 2 === 0 ? "var(--color-white)" : "var(--surface-subtle)" }}>
                          <td style={{ padding: "0.85rem", fontWeight: 700, color: "var(--color-gray-900)" }}>
                            {res.Subject?.SubjectName || `Subject ${res.SubjectID}`}
                          </td>
                          <td style={{ padding: "0.85rem", textAlign: "center" }}>{res.CAScore}</td>
                          <td style={{ padding: "0.85rem", textAlign: "center" }}>
                            <div style={{ fontWeight: examFmt.isIncomplete ? 700 : 600, color: examFmt.isIncomplete ? "var(--status-warning-text)" : undefined }}>
                              {examFmt.primaryText}
                            </div>
                            {examFmt.breakdownText && (
                              <div style={{ fontSize: "0.72rem", color: "var(--text-muted)", marginTop: "0.15rem" }}>
                                {examFmt.breakdownText}
                              </div>
                            )}
                          </td>
                          <td style={{ padding: "0.85rem", textAlign: "center", fontWeight: 800, color: examFmt.isIncomplete ? "var(--status-warning-text)" : "var(--color-gray-900)" }}>
                            {examFmt.isIncomplete ? "Pending" : res.TotalScore}
                          </td>
                          <td
                            style={{
                              padding: "0.85rem",
                              textAlign: "center",
                              color: examFmt.isIncomplete
                                ? "var(--status-warning-text)"
                                : res.Grade === "F" || res.Grade === "F9"
                                ? "var(--badge-danger-text)"
                                : "var(--badge-success-text)",
                              fontWeight: 800,
                            }}
                          >
                            {examFmt.isIncomplete ? "INC" : res.Grade}
                          </td>
                          <td style={{ padding: "0.85rem", fontSize: "0.85rem", color: "var(--color-gray-600)" }}>
                            {examFmt.isIncomplete
                              ? "Pending Exam Component"
                              : deriveRemark(res.Grade, res.Remark, resultData.student?.Class?.Level)}
                          </td>
                        </tr>
                      );
                    })
                  ) : (
                    <tr>
                      <td colSpan={6} style={{ padding: "1.5rem", textAlign: "center", color: "var(--color-gray-500)" }}>
                        No results found for this term.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Affective & Psychomotor Behavioral Domain Ratings */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 260px), 1fr))",
                gap: "1rem",
                marginTop: "1.35rem",
              }}
            >
              <div
                style={{
                  background: "var(--surface-subtle)",
                  border: "1px solid var(--color-gray-200)",
                  borderRadius: "10px",
                  padding: "1rem 1.15rem",
                }}
              >
                <div
                  style={{
                    fontSize: "0.75rem",
                    fontWeight: 800,
                    color: "var(--color-navy-blue)",
                    textTransform: "uppercase",
                    letterSpacing: "0.5px",
                    marginBottom: "0.65rem",
                    borderBottom: "1px solid var(--color-gray-200)",
                    paddingBottom: "0.4rem",
                  }}
                >
                  Affective Domain Assessment (1–5 Scale)
                </div>
                <div style={{ display: "grid", gap: "0.35rem", fontSize: "0.83rem" }}>
                  {Object.entries(parsedAffective).map(([key, val]) => (
                    <div key={key} style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <span style={{ color: "var(--color-gray-600)", textTransform: "capitalize" }}>
                        {key.replace(/([A-Z])/g, " $1")}
                      </span>
                      <span style={{ fontWeight: 800, color: "var(--color-gray-900)" }}>{String(val)} / 5</span>
                    </div>
                  ))}
                </div>
              </div>

              <div
                style={{
                  background: "var(--badge-success-bg)",
                  border: "1px solid var(--color-primary-green)",
                  borderRadius: "10px",
                  padding: "1rem 1.15rem",
                }}
              >
                <div
                  style={{
                    fontSize: "0.75rem",
                    fontWeight: 800,
                    color: "var(--badge-success-text)",
                    textTransform: "uppercase",
                    letterSpacing: "0.5px",
                    marginBottom: "0.65rem",
                    borderBottom: "1px solid var(--color-primary-green)",
                    paddingBottom: "0.4rem",
                  }}
                >
                  Psychomotor Skills Assessment (1–5 Scale)
                </div>
                <div style={{ display: "grid", gap: "0.35rem", fontSize: "0.83rem" }}>
                  {Object.entries(parsedPsychomotor).map(([key, val]) => (
                    <div key={key} style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <span style={{ color: "var(--color-gray-900)", textTransform: "capitalize" }}>
                        {key.replace(/([A-Z])/g, " $1")}
                      </span>
                      <span style={{ fontWeight: 800, color: "var(--badge-success-text)" }}>{String(val)} / 5</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Official Remarks & Verification Footer */}
            <div
              style={{
                marginTop: "1.25rem",
                background: "var(--badge-success-bg)",
                border: "1px solid var(--color-primary-green)",
                borderRadius: "10px",
                padding: "1.15rem 1.25rem",
                fontSize: "0.88rem",
                color: "var(--color-gray-900)",
              }}
            >
              <div style={{ marginBottom: "0.5rem" }}>
                <strong>Class Teacher&apos;s Remark:</strong> {formMasterRemark}
              </div>
              <div>
                <strong>Principal&apos;s Official Remark:</strong> {principalRemark}
              </div>
            </div>

            <div
              style={{
                marginTop: "1.25rem",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: "0.75rem",
                fontSize: "0.8rem",
                color: "var(--color-gray-500)",
              }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: "0.35rem", color: "var(--badge-success-text)", fontWeight: 700 }}>
                <FiCheckCircle /> Verified via Scratch Card ({resultData.cardMeta?.serialNumber || "ACTIVE"})
              </span>
              <span>
                Remaining Card Checks: <strong>{resultData.cardMeta?.remainingUses ?? "—"}</strong>
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default function ResultsPage() {
  return (
    <Suspense
      fallback={
        <div style={{ padding: "2rem", textAlign: "center", color: "var(--color-gray-500)" }}>
          Loading Terminal Results Checker...
        </div>
      }
    >
      <ResultsPageInner />
    </Suspense>
  );
}
