"use client";

import { useState, useEffect, useRef } from "react";
import {
  getTeacherDashboardData,
  getStudentsAndScoresForSubject,
  saveSubjectScoresBatch,
  submitSubjectToFormMaster,
  saveFormMasterRemarks,
  submitClassResultsToAdmin,
  requestSubjectSheetUnlock,
  approveSubjectSheetUnlock,
  generateScoreSheetTemplateCsv,
  stageScoreSheetImportCsv,
  commitScoreSheetImportBatch,
  previewCbtScoresForSubjectCa,
  listClassSubjectScheduledExamsForGradebook,
  commitStrictExamScoresToGradebook,
  configureSubjectExamMode,
} from "@/app/actions/results";
import { previewStrictExamScoresForResultSync } from "@/app/actions/cbtExams";
import {
  computeHybridExamOutcome,
  toScoreTenths,
  type ExamModeValue,
} from "@/lib/hybrid-scoring";
import { getAttendanceForClass, markClassAttendanceBatch } from "@/app/actions/attendance";
import {
  createCustomCbtQuestion,
  getTeacherCustomCbtQuestions,
  deleteCustomCbtQuestion,
} from "@/app/actions/elearning";
import { SUBJECTS, EXAM_TYPES } from "@/lib/cbt-constants";
import { calculateGrade, resolveGradeBandsForLevel } from "@/lib/grading";
import Link from "next/link";
import ClassListSyncModal from "@/components/portal/ClassListSyncModal";
import ExamBankAndSchedulerStudio, {
  type AppliedExamScoreSyncPayload,
} from "@/components/cbt/ExamBankAndSchedulerStudio";
import {
  FiCheckCircle,
  FiClock,
  FiLock,
  FiSend,
  FiSave,
  FiLayers,
  FiBookOpen,
  FiUserCheck,
  FiPrinter,
  FiStar,
  FiAlertCircle,
  FiDownload,
  FiUploadCloud,
  FiCalendar,
  FiCpu,
  FiPlus,
  FiTrash2,
  FiAward,
} from "react-icons/fi";

type TeacherTab = "subject-scores" | "class-teacher-hub" | "attendance-hub" | "elearning-studio";

function normalizeTeacherTab(tab?: string | null): TeacherTab | null {
  if (!tab) return null;
  if (tab === "form-master-hub" || tab === "class-teacher-hub") return "class-teacher-hub";
  if (tab === "subject-scores" || tab === "attendance-hub" || tab === "elearning-studio") {
    return tab;
  }
  return null;
}

export default function TeacherDashboard({
  teacherId,
  initialAssignments,
  initialTab,
}: {
  teacherId?: string;
  initialAssignments?: any[];
  initialTab?: string;
}) {
  const [dashboardData, setDashboardData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  // Tab State: "subject-scores" vs "class-teacher-hub" vs "attendance-hub" vs "elearning-studio"
  const [activeTab, setActiveTab] = useState<TeacherTab>(
    normalizeTeacherTab(initialTab) || "subject-scores"
  );
  const [prevInitialTab, setPrevInitialTab] = useState(initialTab);
  if (initialTab !== prevInitialTab) {
    setPrevInitialTab(initialTab);
    const normalizedNext = normalizeTeacherTab(initialTab);
    if (normalizedNext) {
      setActiveTab(normalizedNext);
    }
  }

  useEffect(() => {
    if (normalizeTeacherTab(initialTab) || typeof window === "undefined") return;
    const normalizedUrl = normalizeTeacherTab(
      new URLSearchParams(window.location.search).get("tab")
    );
    if (!normalizedUrl) return;
    const rafId = window.requestAnimationFrame(() => {
      setActiveTab(normalizedUrl);
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [initialTab]);

  // Class List PDF Sync Modal
  const [showSyncModal, setShowSyncModal] = useState(false);
  const [syncClassId, setSyncClassId] = useState<number | undefined>(undefined);

  // Subject Score Entry State
  const [selectedAllocationId, setSelectedAllocationId] = useState<string>("");
  const [subjectStudents, setSubjectStudents] = useState<any[]>([]);
  const [scoreInputs, setScoreInputs] = useState<
    Record<number, { ca: string; exam: string; theory?: string }>
  >({});
  const [examConfig, setExamConfig] = useState<{
    examMode: ExamModeValue;
    examCbtMaxTenths: number;
    examTheoryMaxTenths: number;
  }>({
    examMode: "COMBINED",
    examCbtMaxTenths: 400,
    examTheoryMaxTenths: 200,
  });
  const [canConfigureExamMode, setCanConfigureExamMode] = useState(false);
  const [showExamModeModal, setShowExamModeModal] = useState(false);
  const [modeDraftType, setModeDraftType] = useState<ExamModeValue>("COMBINED");
  const [modeDraftCbtMax, setModeDraftCbtMax] = useState<number>(40);
  const [modeImpactWarning, setModeImpactWarning] = useState<any | null>(null);
  const [savingExamMode, setSavingExamMode] = useState(false);
  const [overrideTargetStudent, setOverrideTargetStudent] = useState<any | null>(null);
  const [overrideCbtScoreInput, setOverrideCbtScoreInput] = useState<string>("");
  const [overrideReasonInput, setOverrideReasonInput] = useState<string>("");
  const [savingCbtOverride, setSavingCbtOverride] = useState(false);
  const [isSubjectSubmitted, setIsSubjectSubmitted] = useState(false);
  const [loadingStudents, setLoadingStudents] = useState(false);
  const [savingScores, setSavingScores] = useState(false);

  // Section B.4.3 Import Staging State
  const [stagedBatch, setStagedBatch] = useState<any>(null);
  const [isStaleImportTemplate, setIsStaleImportTemplate] = useState(false);

  // CBT -> CA Sync Preview State (Option C)
  const [showCbtSyncModal, setShowCbtSyncModal] = useState(false);
  const [cbtSyncWeight, setCbtSyncWeight] = useState<number>(20);
  const [cbtSyncPreview, setCbtSyncPreview] = useState<any | null>(null);
  const [loadingCbtSync, setLoadingCbtSync] = useState(false);

  // Official Scheduled CBT Exam -> Terminal Gradebook Sync State
  const [showOfficialExamSyncModal, setShowOfficialExamSyncModal] = useState(false);
  const [officialExamList, setOfficialExamList] = useState<any[]>([]);
  const [selectedOfficialExamId, setSelectedOfficialExamId] = useState<string>("");
  const [officialSyncColumn, setOfficialSyncColumn] = useState<"ca" | "exam">("exam");
  const [officialSyncWeight, setOfficialSyncWeight] = useState<number>(60);
  const [officialOverwriteMode, setOfficialOverwriteMode] = useState<
    "OVERWRITE_MATCHED" | "FILL_BLANKS_ONLY"
  >("OVERWRITE_MATCHED");
  const [officialExamPreview, setOfficialExamPreview] = useState<any | null>(null);
  const [loadingOfficialExamSync, setLoadingOfficialExamSync] = useState(false);
  const [committingOfficialExamSync, setCommittingOfficialExamSync] = useState(false);

  // Form Master Remark State
  const [selectedStudentForRemark, setSelectedStudentForRemark] = useState<any>(null);
  const [formMasterRemarkText, setFormMasterRemarkText] = useState("");
  const [principalRemarkText, setPrincipalRemarkText] = useState("");
  const [affectiveTraits, setAffectiveTraits] = useState<Record<string, number>>({
    punctuality: 5,
    neatness: 5,
    politeness: 5,
    attentiveness: 4,
    selfControl: 5,
  });
  const [psychomotorTraits, setPsychomotorTraits] = useState<Record<string, number>>({
    handwriting: 4,
    sports: 5,
    verbalFluency: 4,
    laboratorySkills: 4,
    musicalSkills: 4,
  });

  // Daily Attendance Roll Call State
  const [attendanceDate, setAttendanceDate] = useState<string>(() => new Date().toISOString().split("T")[0]);
  const [attendanceMap, setAttendanceMap] = useState<Record<number, { status: string; notes: string }>>({});
  const [loadingAttendance, setLoadingAttendance] = useState(false);
  const [savingAttendance, setSavingAttendance] = useState(false);

  // Track A: Custom CBT Questions Builder State
  const [customQuestions, setCustomQuestions] = useState<any[]>([]);
  const [qSubject, setQSubject] = useState<string>(SUBJECTS[0]);
  const [qExamBody, setQExamBody] = useState<string>(EXAM_TYPES[0]);
  const [qTopic, setQTopic] = useState<string>("");
  const [qStem, setQStem] = useState<string>("");
  const [qOptA, setQOptA] = useState<string>("");
  const [qOptB, setQOptB] = useState<string>("");
  const [qOptC, setQOptC] = useState<string>("");
  const [qOptD, setQOptD] = useState<string>("");
  const [qCorrectKey, setQCorrectKey] = useState<"A" | "B" | "C" | "D">("A");
  const [qExplanation, setQExplanation] = useState<string>("");
  const [qBankScope, setQBankScope] = useState<"OPEN_BANK" | "EXAM_ONLY">("EXAM_ONLY");
  const [savingQuestion, setSavingQuestion] = useState(false);
  const pendingExamSyncRef = useRef<AppliedExamScoreSyncPayload | null>(null);

  const loadElearningStudio = async () => {
    const qRes = await getTeacherCustomCbtQuestions();
    if (qRes.success) setCustomQuestions(qRes.questions || []);
  };

  const loadData = async () => {
    setLoading(true);
    const res = await getTeacherDashboardData();
    if (res.success && res.subjectAllocations) {
      setDashboardData(res);
      if (res.subjectAllocations.length > 0 && !selectedAllocationId) {
        setSelectedAllocationId(res.subjectAllocations[0].id.toString());
      }
    } else {
      setError(res.error || "Failed to load dashboard data");
    }
    setLoading(false);
    loadElearningStudio();
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [res, qRes] = await Promise.all([
        getTeacherDashboardData(),
        getTeacherCustomCbtQuestions(),
      ]);
      if (cancelled) return;
      if (res.success && res.subjectAllocations) {
        setDashboardData(res);
        if (res.subjectAllocations.length > 0) {
          setSelectedAllocationId((prev) => prev || res.subjectAllocations[0].id.toString());
        }
      } else {
        setError(res.error || "Failed to load dashboard data");
      }
      if (qRes.success) {
        setCustomQuestions(qRes.questions || []);
      }
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleCreateCustomQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingQuestion(true);
    setError("");
    setSuccess("");
    const res = await createCustomCbtQuestion({
      subjectCode: qSubject,
      examBody: qExamBody,
      bankScope: qBankScope,
      topic: qTopic,
      stem: qStem,
      optionA: qOptA,
      optionB: qOptB,
      optionC: qOptC,
      optionD: qOptD,
      correctKey: qCorrectKey,
      explanation: qExplanation,
    });
    if (res.success) {
      setSuccess(
        `✅ Question published to ${qBankScope === "EXAM_ONLY" ? "Confidential Exam Bank (hidden from student practice)" : "Student Practice Question Bank"}!`
      );
      setQStem("");
      setQOptA("");
      setQOptB("");
      setQOptC("");
      setQOptD("");
      setQExplanation("");
      await loadElearningStudio();
    } else {
      setError(res.error || "Failed to publish custom CBT question.");
    }
    setSavingQuestion(false);
  };

  const handleDeleteCustomQuestion = async (questionId: string) => {
    const res = await deleteCustomCbtQuestion(questionId);
    if (res.success) {
      await loadElearningStudio();
    }
  };

  // Fetch students & current scores when subject allocation changes
  useEffect(() => {
    if (!selectedAllocationId || !dashboardData?.subjectAllocations) return;

    const allocation = dashboardData.subjectAllocations.find((a: any) => a.id.toString() === selectedAllocationId);
    if (!allocation) return;

    async function fetchScores() {
      setLoadingStudents(true);
      const res = await getStudentsAndScoresForSubject(
        allocation.ClassID,
        allocation.SubjectID,
        dashboardData.activeTerm?.TermID
      );

      if (res.success) {
        setSubjectStudents(res.students || []);
        setIsSubjectSubmitted(res.isSubmitted || false);
        setCanConfigureExamMode(Boolean((res as any).canConfigureExamMode));
        if ((res as any).examConfig) {
          setExamConfig((res as any).examConfig);
        }

        const storageKey = `wof_draft_${allocation.ClassID}_${allocation.SubjectID}_${dashboardData.activeTerm?.TermID}`;
        let cachedDraft: Record<number, { ca: string; exam: string; theory?: string }> | null = null;
        try {
          const raw = localStorage.getItem(storageKey);
          if (raw) cachedDraft = JSON.parse(raw);
        } catch {}

        // Populate score input dictionary (merge localStorage draft if not yet submitted)
        const initialMap: Record<number, { ca: string; exam: string; theory?: string }> = {};
        res.students?.forEach((st: any) => {
          const r = st.Results?.[0];
          const draft = !res.isSubmitted ? cachedDraft?.[st.StudentID] : undefined;
          const dbCa =
            r?.CAScoreTenths !== null && r?.CAScoreTenths !== undefined
              ? String(r.CAScoreTenths / 10)
              : r?.CAScore !== undefined
              ? r.CAScore.toString()
              : "";
          const dbExam =
            r?.ExamScoreTenths !== null && r?.ExamScoreTenths !== undefined
              ? String(r.ExamScoreTenths / 10)
              : r?.ExamScore !== undefined && r?.ExamResultStatus !== "PENDING" && r?.ExamResultStatus !== "PARTIALLY_MARKED"
              ? r.ExamScore.toString()
              : "";
          const dbTheory =
            r?.ExamTheoryTenths !== null && r?.ExamTheoryTenths !== undefined
              ? String(r.ExamTheoryTenths / 10)
              : "";
          initialMap[st.StudentID] = {
            ca: draft?.ca !== undefined ? draft.ca : dbCa,
            exam: draft?.exam !== undefined ? draft.exam : dbExam,
            theory: draft?.theory !== undefined ? draft.theory : dbTheory,
          };
        });

        const pendingSync = pendingExamSyncRef.current;
        if (
          pendingSync &&
          pendingSync.classId === allocation.ClassID &&
          pendingSync.subjectId === allocation.SubjectID
        ) {
          let mergedCount = 0;
          for (const item of pendingSync.items) {
            if (item.hasAttempt && item.scaledScore !== null && initialMap[item.studentId]) {
              initialMap[item.studentId] = {
                ...initialMap[item.studentId],
                [pendingSync.targetColumn]: String(item.scaledScore),
              };
              mergedCount++;
            }
          }
          pendingExamSyncRef.current = null;
          setSuccess(
            `✅ Populated ${pendingSync.targetColumn.toUpperCase()} scores for ${mergedCount} student(s) from "${pendingSync.examTitle}" (/${pendingSync.maxWeight}). Review and click Save Draft!`
          );
        }

        setScoreInputs(initialMap);
      }
      setLoadingStudents(false);
    }

    fetchScores();
  }, [selectedAllocationId, dashboardData?.activeTerm?.TermID]);

  const selectedAllocation = dashboardData?.subjectAllocations?.find(
    (a: any) => a.id.toString() === selectedAllocationId
  );

  const handleScoreChange = (studentId: number, field: "ca" | "exam" | "theory", val: string) => {
    setScoreInputs(prev => {
      const next = {
        ...prev,
        [studentId]: {
          ...prev[studentId],
          [field]: val
        }
      };
      if (selectedAllocation && dashboardData?.activeTerm?.TermID) {
        const storageKey = `wof_draft_${selectedAllocation.ClassID}_${selectedAllocation.SubjectID}_${dashboardData.activeTerm.TermID}`;
        try {
          localStorage.setItem(storageKey, JSON.stringify(next));
        } catch {}
      }
      return next;
    });
  };

  const handleRequestUnlock = async () => {
    if (!selectedAllocation || !dashboardData?.activeTerm) return;
    const reason = prompt("Enter a reason for requesting a score-sheet unlock (requires Class Teacher or Principal approval):");
    if (!reason || reason.trim().length < 5) return;

    setSavingScores(true);
    setError("");
    setSuccess("");
    const res = await requestSubjectSheetUnlock(
      selectedAllocation.SubjectID,
      selectedAllocation.ClassID,
      dashboardData.activeTerm.TermID,
      reason.trim()
    );
    if (res.success) {
      setSuccess("Unlock request sent to the Class Teacher and Principal for approval.");
    } else {
      setError(res.error || "Failed to request sheet unlock");
    }
    setSavingScores(false);
  };

  const buildGradebookSavePayload = () =>
    subjectStudents.map((st) => {
      const rawCa = (scoreInputs[st.StudentID]?.ca ?? "").trim();
      const caScore = rawCa === "" ? null : parseFloat(rawCa);

      if (examConfig.examMode === "HYBRID") {
        const rawTheory = (scoreInputs[st.StudentID]?.theory ?? "").trim();
        const examTheoryScore = rawTheory === "" ? null : parseFloat(rawTheory);
        return {
          studentId: st.StudentID,
          caScore,
          // Never send examCbtScore from ordinary teacher grid save:
          // server preserves locked DB ExamCbtTenths and recalculates ExamScoreTenths authoritatively.
          examTheoryScore,
        };
      }

      const rawExam = (scoreInputs[st.StudentID]?.exam ?? "").trim();
      const examScore = rawExam === "" ? null : parseFloat(rawExam);
      return {
        studentId: st.StudentID,
        caScore,
        examScore,
      };
    });

  const refreshActiveSubjectSheet = async () => {
    if (!selectedAllocation || !dashboardData?.activeTerm) return;
    const storageKey = `wof_draft_${selectedAllocation.ClassID}_${selectedAllocation.SubjectID}_${dashboardData.activeTerm.TermID}`;
    try {
      localStorage.removeItem(storageKey);
    } catch {}

    const refreshed = await getStudentsAndScoresForSubject(
      selectedAllocation.ClassID,
      selectedAllocation.SubjectID,
      dashboardData.activeTerm.TermID
    );
    if (refreshed.success) {
      setSubjectStudents(refreshed.students || []);
      setIsSubjectSubmitted(refreshed.isSubmitted || false);
      if ((refreshed as any).examConfig) {
        setExamConfig((refreshed as any).examConfig);
      }
      const nextMap: Record<number, { ca: string; exam: string; theory?: string }> = {};
      refreshed.students?.forEach((st: any) => {
        const r = st.Results?.[0];
        nextMap[st.StudentID] = {
          ca:
            r?.CAScoreTenths !== null && r?.CAScoreTenths !== undefined
              ? String(r.CAScoreTenths / 10)
              : r?.CAScore !== undefined
              ? r.CAScore.toString()
              : "",
          exam:
            r?.ExamScoreTenths !== null && r?.ExamScoreTenths !== undefined
              ? String(r.ExamScoreTenths / 10)
              : r?.ExamScore !== undefined && r?.ExamResultStatus !== "PENDING" && r?.ExamResultStatus !== "PARTIALLY_MARKED"
              ? r.ExamScore.toString()
              : "",
          theory:
            r?.ExamTheoryTenths !== null && r?.ExamTheoryTenths !== undefined
              ? String(r.ExamTheoryTenths / 10)
              : "",
        };
      });
      setScoreInputs(nextMap);
    }
  };

  const handleSaveExamModeConfig = async (confirmImpact = false) => {
    if (!selectedAllocation || !dashboardData?.activeTerm) return;
    setSavingExamMode(true);
    setError("");
    setSuccess("");
    const res = await configureSubjectExamMode({
      classId: selectedAllocation.ClassID,
      subjectId: selectedAllocation.SubjectID,
      termId: dashboardData.activeTerm.TermID,
      examMode: modeDraftType,
      examCbtMaxMarks: modeDraftCbtMax,
      examTheoryMaxMarks: 60 - modeDraftCbtMax,
      confirmImpact,
    });
    setSavingExamMode(false);
    if ((res as any).requiresConfirmation) {
      setModeImpactWarning((res as any).impact);
      return;
    }
    if (res.success) {
      setShowExamModeModal(false);
      setModeImpactWarning(null);
      setSuccess(res.message || "Examination mode updated.");
      await refreshActiveSubjectSheet();
    } else {
      setError(res.error || "Failed to update examination mode.");
    }
  };

  const handleSaveCbtObjectiveOverride = async () => {
    if (!overrideTargetStudent || !selectedAllocation || !dashboardData?.activeTerm) return;
    const trimmedReason = overrideReasonInput.trim();
    if (trimmedReason.length < 5) {
      setError("A written override reason (minimum 5 characters) is mandatory.");
      return;
    }
    const parsedCbt = overrideCbtScoreInput.trim() === "" ? null : parseFloat(overrideCbtScoreInput);
    const cbtMax = examConfig.examCbtMaxTenths / 10;
    if (parsedCbt !== null && (Number.isNaN(parsedCbt) || parsedCbt < 0 || parsedCbt > cbtMax)) {
      setError(`CBT Objective override must be between 0 and ${cbtMax}.`);
      return;
    }

    const r = overrideTargetStudent.Results?.[0];
    const caVal =
      (scoreInputs[overrideTargetStudent.StudentID]?.ca ?? "").trim() === ""
        ? null
        : parseFloat(scoreInputs[overrideTargetStudent.StudentID]?.ca);
    const theoryVal =
      (scoreInputs[overrideTargetStudent.StudentID]?.theory ?? "").trim() === ""
        ? r?.ExamTheoryTenths !== null && r?.ExamTheoryTenths !== undefined
          ? r.ExamTheoryTenths / 10
          : null
        : parseFloat(scoreInputs[overrideTargetStudent.StudentID]?.theory || "");

    setSavingCbtOverride(true);
    setError("");
    setSuccess("");
    const res = await saveSubjectScoresBatch({
      subjectId: selectedAllocation.SubjectID,
      classId: selectedAllocation.ClassID,
      termId: dashboardData.activeTerm.TermID,
      scores: [
        {
          studentId: overrideTargetStudent.StudentID,
          caScore: caVal,
          examCbtScore: parsedCbt,
          examTheoryScore: theoryVal,
          cbtOverrideReason: trimmedReason,
        },
      ],
    });
    setSavingCbtOverride(false);

    if (res.success) {
      setOverrideTargetStudent(null);
      setOverrideCbtScoreInput("");
      setOverrideReasonInput("");
      await refreshActiveSubjectSheet();
      setSuccess("Audited CBT Objective score override saved cleanly.");
    } else {
      setError(res.error || "Failed to apply CBT Objective override.");
    }
  };

  const handleSaveDraft = async () => {
    if (!selectedAllocation || !dashboardData?.activeTerm) return;

    setSavingScores(true);
    setError("");
    setSuccess("");

    const payload = buildGradebookSavePayload();

    const res = await saveSubjectScoresBatch({
      subjectId: selectedAllocation.SubjectID,
      classId: selectedAllocation.ClassID,
      termId: dashboardData.activeTerm.TermID,
      scores: payload,
    });

    if (res.success) {
      await refreshActiveSubjectSheet();
      setSuccess(res.message || "Scores saved as draft successfully!");
    } else {
      setError(res.error || "Failed to save scores");
    }
    setSavingScores(false);
  };

  // Section B.4.3: Download Class Roster CSV Template
  const handleDownloadTemplate = async () => {
    if (!selectedAllocation || !dashboardData?.activeTerm) return;
    setSavingScores(true);
    setError("");
    const res = await generateScoreSheetTemplateCsv(
      selectedAllocation.ClassID,
      selectedAllocation.SubjectID,
      dashboardData.activeTerm.TermID
    );
    if (res.success && res.csv) {
      const blob = new Blob([res.csv], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = res.fileName || "score_template.csv";
      a.click();
      URL.revokeObjectURL(url);
      setSuccess(`Downloaded roster template (${res.fileName}).`);
    } else {
      setError(res.error || "Failed to generate CSV template.");
    }
    setSavingScores(false);
  };

  // Section B.4.3: Upload & Stage CSV into ImportBatch / ImportRow
  const handleStageCsvUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selectedAllocation || !dashboardData?.activeTerm) return;

    setSavingScores(true);
    setError("");
    setSuccess("");

    const reader = new FileReader();
    reader.onload = async (evt) => {
      const csvContent = String(evt.target?.result || "");
      const res = await stageScoreSheetImportCsv({
        classId: selectedAllocation.ClassID,
        subjectId: selectedAllocation.SubjectID,
        termId: dashboardData.activeTerm.TermID,
        csvContent,
        fileName: file.name,
      });

      if (res.success && res.batch) {
        setStagedBatch(res.batch);
        setIsStaleImportTemplate(Boolean(res.isStaleTemplate));
        setSuccess(
          `Staged ${res.batch.rowCount} rows (${res.batch.errorCount} validation error(s)). Review the preview below before committing.`
        );
      } else {
        setError(res.error || "Failed to stage CSV import.");
      }
      setSavingScores(false);
      e.target.value = "";
    };
    reader.readAsText(file);
  };

  // Section B.4.3: Commit Staged ImportBatch via Single Write Path
  const handleCommitImportBatch = async () => {
    if (!stagedBatch) return;
    setSavingScores(true);
    setError("");
    setSuccess("");

    const res = await commitScoreSheetImportBatch(stagedBatch.id);
    if (res.success) {
      setSuccess(res.message || "Import batch committed!");
      setStagedBatch(null);
      // Reload scores
      const refreshed = await getStudentsAndScoresForSubject(
        selectedAllocation.ClassID,
        selectedAllocation.SubjectID,
        dashboardData.activeTerm?.TermID
      );
      if (refreshed.success) {
        setSubjectStudents(refreshed.students || []);
        const nextMap: Record<number, { ca: string; exam: string }> = {};
        refreshed.students?.forEach((st: any) => {
          const r = st.Results?.[0];
          nextMap[st.StudentID] = {
            ca: r?.CAScore !== undefined ? r.CAScore.toString() : "",
            exam: r?.ExamScore !== undefined ? r.ExamScore.toString() : "",
          };
        });
        setScoreInputs(nextMap);
      }
    } else {
      setError(res.error || "Failed to commit import batch.");
    }
    setSavingScores(false);
  };

  const handleApplyStrictExamScores = (payload: AppliedExamScoreSyncPayload) => {
    const matchingAlloc = dashboardData?.subjectAllocations?.find(
      (a: any) => a.ClassID === payload.classId && a.SubjectID === payload.subjectId
    );
    if (!matchingAlloc) {
      setError("Could not locate matching subject allocation for this exam score sheet.");
      return;
    }

    if (selectedAllocationId === matchingAlloc.id.toString() && !loadingStudents) {
      let updatedCount = 0;
      setScoreInputs((prev) => {
        const next = { ...prev };
        for (const item of payload.items) {
          if (item.hasAttempt && item.scaledScore !== null) {
            next[item.studentId] = {
              ca: next[item.studentId]?.ca ?? "",
              exam: next[item.studentId]?.exam ?? "",
              [payload.targetColumn]: String(item.scaledScore),
            };
            updatedCount++;
          }
        }
        return next;
      });
      setSuccess(
        `✅ Populated ${payload.targetColumn.toUpperCase()} scores for ${updatedCount} student(s) from "${payload.examTitle}" (/${payload.maxWeight}). Review and click "Save Draft" or "Submit to Class Teacher".`
      );
      setActiveTab("subject-scores");
      return;
    }

    pendingExamSyncRef.current = payload;
    setSelectedAllocationId(matchingAlloc.id.toString());
    setActiveTab("subject-scores");
  };

  const handleOpenCbtSyncModal = async (overrideWeight?: number) => {
    if (!selectedAllocation || !dashboardData?.activeTerm) return;
    const weightToUse = overrideWeight ?? cbtSyncWeight;
    setShowCbtSyncModal(true);
    setLoadingCbtSync(true);
    setError("");
    const res = await previewCbtScoresForSubjectCa({
      classId: selectedAllocation.ClassID,
      subjectId: selectedAllocation.SubjectID,
      termId: dashboardData.activeTerm.TermID,
      maxCaWeight: weightToUse,
    });
    setLoadingCbtSync(false);
    if (res.success) {
      setCbtSyncPreview(res);
    } else {
      setError(res.error || "Failed to fetch CBT scores.");
    }
  };

  const handleApplyCbtScoresToCaGrid = () => {
    if (!cbtSyncPreview?.items) return;
    let updatedCount = 0;
    setScoreInputs((prev) => {
      const next = { ...prev };
      for (const item of cbtSyncPreview.items) {
        if (item.hasAttempt && item.scaledCa !== null) {
          next[item.studentId] = {
            ca: String(item.scaledCa),
            exam: next[item.studentId]?.exam ?? "",
          };
          updatedCount++;
        }
      }
      return next;
    });
    setShowCbtSyncModal(false);
    setSuccess(
      `✅ Populated CA scores for ${updatedCount} student(s) from completed CBT tests (scaled out of ${cbtSyncPreview.maxCaWeight}). Review and click "Save Draft" or "Submit to Class Teacher".`
    );
  };

  const loadOfficialExamPreview = async (
    examId: string,
    targetColumn: "ca" | "exam",
    maxWeight: number
  ) => {
    if (!examId) {
      setOfficialExamPreview(null);
      return;
    }
    setLoadingOfficialExamSync(true);
    setError("");
    const previewRes = await previewStrictExamScoresForResultSync({
      examId,
      targetColumn,
      maxWeight,
    });
    setLoadingOfficialExamSync(false);
    if (previewRes.success) {
      setOfficialExamPreview(previewRes);
    } else {
      setOfficialExamPreview(null);
      setError(previewRes.error || "Failed to preview official CBT exam scores.");
    }
  };

  const handleOpenOfficialExamSyncModal = async () => {
    if (!selectedAllocation || !dashboardData?.activeTerm) return;
    setShowOfficialExamSyncModal(true);
    setLoadingOfficialExamSync(true);
    setOfficialExamPreview(null);
    setError("");

    const listRes = await listClassSubjectScheduledExamsForGradebook({
      classId: selectedAllocation.ClassID,
      subjectId: selectedAllocation.SubjectID,
      termId: dashboardData.activeTerm.TermID,
    });

    if (!listRes.success) {
      setLoadingOfficialExamSync(false);
      setError(listRes.error || "Failed to load official CBT exams for this subject.");
      return;
    }

    const exams = listRes.exams || [];
    setOfficialExamList(exams);
    if (exams.length === 0) {
      setSelectedOfficialExamId("");
      setLoadingOfficialExamSync(false);
      return;
    }

    const preferred = exams.find((ex: any) => ex.gradableStudentCount > 0) || exams[0];
    const defaultCol: "ca" | "exam" = preferred.examType === "TERMINAL_EXAM" ? "exam" : "ca";
    const defaultW = defaultCol === "exam" ? 60 : 20;

    setSelectedOfficialExamId(preferred.id);
    setOfficialSyncColumn(defaultCol);
    setOfficialSyncWeight(defaultW);
    await loadOfficialExamPreview(preferred.id, defaultCol, defaultW);
  };

  const handleApplyOfficialExamToGrid = () => {
    if (!officialExamPreview?.items) return;
    let updatedCount = 0;
    setScoreInputs((prev) => {
      const next = { ...prev };
      for (const item of officialExamPreview.items) {
        if (!item.hasAttempt || item.scaledScore === null) continue;
        if (item.existingStatus === "ABSENT" || item.existingStatus === "EXEMPT") continue;
        const currentVal = Number(next[item.studentId]?.[officialSyncColumn] || 0);
        if (officialOverwriteMode === "FILL_BLANKS_ONLY" && currentVal > 0) continue;
        next[item.studentId] = {
          ca: next[item.studentId]?.ca ?? "",
          exam: next[item.studentId]?.exam ?? "",
          [officialSyncColumn]: String(item.scaledScore),
        };
        updatedCount++;
      }
      return next;
    });
    setShowOfficialExamSyncModal(false);
    setSuccess(
      `✅ Populated ${officialSyncColumn.toUpperCase()} scores for ${updatedCount} student(s) from "${officialExamPreview.title}" (/${officialExamPreview.maxWeight}). Review and click "Save Draft" or "Submit to Class Teacher".`
    );
  };

  const handleCommitOfficialExamToGradebook = async () => {
    if (!selectedOfficialExamId || !selectedAllocation || !dashboardData?.activeTerm) return;
    setCommittingOfficialExamSync(true);
    setError("");
    setSuccess("");

    const res = await commitStrictExamScoresToGradebook({
      examId: selectedOfficialExamId,
      targetColumn: officialSyncColumn,
      maxWeight:
        examConfig.examMode === "HYBRID" && officialSyncColumn === "exam"
          ? examConfig.examCbtMaxTenths / 10
          : officialSyncWeight,
      commitMode:
        examConfig.examMode === "HYBRID" && officialSyncColumn === "exam"
          ? "HYBRID_CBT_COMPONENT"
          : "FULL_EXAM",
      overwriteMode: officialOverwriteMode,
    });

    if (res.success) {
      await refreshActiveSubjectSheet();
      setShowOfficialExamSyncModal(false);
      setSuccess(res.message || "Official CBT exam scores committed directly to gradebook.");
    } else {
      setError(res.error || "Failed to commit official CBT exam scores.");
    }
    setCommittingOfficialExamSync(false);
  };

  const handleSubmitToFormMaster = async () => {
    if (!selectedAllocation || !dashboardData?.activeTerm) return;

    const classArmName = selectedAllocation.Class?.ClassName;
    const subjectName = selectedAllocation.Subject?.SubjectName;
    const formMasterName = selectedAllocation.Class?.FormMaster?.Email || "the assigned Class Teacher";

    if (!confirm(`Are you ready to submit final scores for ${subjectName} in ${classArmName} to ${formMasterName}?`)) return;

    setSavingScores(true);
    setError("");
    setSuccess("");

    // 1. Save scores first (preserves Hybrid CBT components and validates server-side)
    const payload = buildGradebookSavePayload();

    const saveRes = await saveSubjectScoresBatch({
      subjectId: selectedAllocation.SubjectID,
      classId: selectedAllocation.ClassID,
      termId: dashboardData.activeTerm.TermID,
      scores: payload
    });
    if (!saveRes.success) {
      setError(saveRes.error || "Failed to save scores before submission.");
      setSavingScores(false);
      return;
    }

    // 2. Submit to Class Teacher
    const res = await submitSubjectToFormMaster(
      selectedAllocation.SubjectID,
      selectedAllocation.ClassID,
      dashboardData.activeTerm.TermID
    );

    if (res.success) {
      setIsSubjectSubmitted(true);
      setSuccess(`Results for ${subjectName} submitted to Class Teacher successfully!`);
    } else {
      setError(res.error || "Failed to submit to Class Teacher");
    }
    setSavingScores(false);
  };

  const openFormMasterModal = (student: any) => {
    setSelectedStudentForRemark(student);
    const existing = student.FormMasterReports?.[0];
    setFormMasterRemarkText(existing?.FormMasterRemark || "A hardworking and disciplined student with great potential.");
    setPrincipalRemarkText(existing?.PrincipalRemark || "Satisfactory academic performance. Keep it up.");
    if (existing?.AffectiveTraits) {
      try {
        setAffectiveTraits(JSON.parse(existing.AffectiveTraits));
      } catch {}
    }
    if (existing?.PsychomotorTraits) {
      try {
        setPsychomotorTraits(JSON.parse(existing.PsychomotorTraits));
      } catch {}
    }
  };

  const handleSaveFormMasterRemark = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedStudentForRemark || !dashboardData?.activeTerm) return;

    setLoading(true);
    setError("");
    setSuccess("");

    const res = await saveFormMasterRemarks({
      studentId: selectedStudentForRemark.StudentID,
      termId: dashboardData.activeTerm.TermID,
      formMasterRemark: formMasterRemarkText,
      principalRemark: principalRemarkText,
      affectiveTraits,
      psychomotorTraits,
    });

    if (res.success) {
      setSuccess(`Remarks & Affective/Psychomotor traits saved for ${selectedStudentForRemark.PreferredName || selectedStudentForRemark.AdmissionNo}`);
      setSelectedStudentForRemark(null);
      loadData();
    } else {
      setError(res.error || "Failed to save remarks");
    }
    setLoading(false);
  };

  // Load attendance records when in attendance-hub or when date/allocation changes
  useEffect(() => {
    if (activeTab !== "attendance-hub" || !selectedAllocation) return;
    async function fetchClassAttendance() {
      setLoadingAttendance(true);
      const res = await getAttendanceForClass(selectedAllocation.ClassID, attendanceDate);
      const map: Record<number, { status: string; notes: string }> = {};
      subjectStudents.forEach((st: any) => {
        map[st.StudentID] = { status: "Present", notes: "" };
      });
      if (res.success && Array.isArray(res.attendances)) {
        res.attendances.forEach((att: any) => {
          map[att.StudentID] = {
            status: att.Status || "Present",
            notes: att.Notes || "",
          };
        });
      }
      setAttendanceMap(map);
      setLoadingAttendance(false);
    }
    fetchClassAttendance();
  }, [activeTab, selectedAllocation?.ClassID, attendanceDate, subjectStudents]);

  const handleSaveClassAttendance = async () => {
    if (!selectedAllocation || !dashboardData?.activeTerm) return;
    setSavingAttendance(true);
    setError("");
    setSuccess("");

    const entries = subjectStudents.map((st: any) => ({
      studentId: st.StudentID,
      status: attendanceMap[st.StudentID]?.status || "Present",
      notes: attendanceMap[st.StudentID]?.notes || "",
    }));

    const res = await markClassAttendanceBatch({
      classId: selectedAllocation.ClassID,
      termId: dashboardData.activeTerm.TermID,
      dateStr: attendanceDate,
      entries,
    });

    if (res.success) {
      setSuccess(res.message || "Daily class attendance saved!");
    } else {
      setError(res.error || "Failed to save daily attendance");
    }
    setSavingAttendance(false);
  };

  const handleSubmitClassToAdmin = async (classId: number, className: string) => {
    if (!dashboardData?.activeTerm) return;
    if (!confirm(`Submit full compilation for ${className} to School Administration / Principal for final publication?`)) return;

    setLoading(true);
    setError("");
    setSuccess("");

    const res = await submitClassResultsToAdmin(classId, dashboardData.activeTerm.TermID);
    if (res.success) {
      setSuccess(`Class ${className} compilation submitted to Admin for publication!`);
      loadData();
    } else {
      setError(res.error || "Failed to submit class to admin");
    }
    setLoading(false);
  };

  if (loading) {
    return (
      <div style={{ background: "var(--color-white)", padding: "3rem", borderRadius: "var(--radius-lg)", textAlign: "center", color: "var(--color-gray-500)" }}>
        Loading Teacher Academic Workspace...
      </div>
    );
  }

  const isTermLocked = dashboardData?.activeTerm?.IsLocked;

  return (
    <div>
      {error && <div style={{ background: "var(--status-error-bg)", color: "var(--status-error-text)", border: "1px solid var(--status-error-border)", padding: "1rem", borderRadius: "var(--radius-md)", marginBottom: "1.5rem", fontWeight: "bold" }}>{error}</div>}
      {success && <div style={{ background: "var(--status-success-bg)", color: "var(--status-success-text)", border: "1px solid var(--status-success-border)", padding: "1rem", borderRadius: "var(--radius-md)", marginBottom: "1.5rem", fontWeight: "bold" }}>{success}</div>}

      {/* Active Academic Term Clock Banner */}
      <div style={{
        background: "linear-gradient(135deg, #0A2540 0%, #14532D 100%)",
        color: "white",
        padding: "1.5rem 2rem",
        borderRadius: "var(--radius-lg)",
        marginBottom: "2rem",
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        flexWrap: "wrap",
        gap: "1rem",
        boxShadow: "var(--shadow-md)"
      }}>
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", marginBottom: "0.25rem" }}>
            <span style={{ background: "rgba(0, 0, 0, 0.35)", color: "#86efac", border: "1px solid #4ade80", padding: "0.2rem 0.6rem", borderRadius: "var(--radius-full)", fontSize: "0.8rem", fontWeight: "bold" }}>
              TEACHER ACADEMIC SUITE
            </span>
            {isTermLocked && (
              <span style={{ background: "rgba(0, 0, 0, 0.35)", color: "#fecaca", border: "1px solid #f87171", padding: "0.2rem 0.6rem", borderRadius: "var(--radius-full)", fontSize: "0.8rem", fontWeight: "bold", display: "flex", alignItems: "center", gap: "0.25rem" }}>
                <FiLock /> SCORE ENTRY LOCKED BY ADMIN
              </span>
            )}
          </div>
          <h2 style={{ color: "white", margin: "0.5rem 0 0 0", fontSize: "1.75rem" }}>
            {dashboardData?.activeTerm?.SessionName} — {dashboardData?.activeTerm?.TermName}
          </h2>
          <p style={{ margin: "0.25rem 0 0 0", color: "#f1f5f9", fontSize: "0.9rem" }}>
            Record Continuous Assessment (CA), Exam scores, Daily Attendance, and Class Teacher remarks.
          </p>
        </div>

        {dashboardData?.isFormMaster && (
          <div style={{ background: "rgba(0, 0, 0, 0.35)", padding: "0.5rem 1rem", borderRadius: "var(--radius-md)", border: "1px solid rgba(255, 255, 255, 0.3)" }}>
            <span style={{ color: "#86efac", fontWeight: "bold", fontSize: "0.85rem" }}>⭐ ASSIGNED CLASS TEACHER</span>
            <div style={{ fontSize: "0.9rem", color: "white", fontWeight: "bold" }}>
              {dashboardData.formMasterClasses.map((c: any) => c.ClassName).join(", ")}
            </div>
          </div>
        )}
      </div>

      {/* Navigation Mode Tabs */}
      <div style={{ display: "flex", gap: "1rem", flexWrap: "wrap", borderBottom: "2px solid var(--color-gray-200)", marginBottom: "2rem" }}>
        <button
          onClick={() => setActiveTab("subject-scores")}
          style={{
            background: "none",
            border: "none",
            padding: "0.75rem 1rem",
            fontSize: "1.02rem",
            fontWeight: "bold",
            color: activeTab === "subject-scores" ? "var(--color-navy-blue)" : "var(--color-gray-500)",
            borderBottom: activeTab === "subject-scores" ? "3px solid var(--color-primary-green)" : "3px solid transparent",
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            gap: "0.5rem"
          }}
        >
          <FiBookOpen /> Enter Subject Scores ({dashboardData?.subjectAllocations?.length || 0} Classes)
        </button>

        {dashboardData?.isFormMaster && (
          <button
            onClick={() => setActiveTab("class-teacher-hub")}
            style={{
              background: "none",
              border: "none",
              padding: "0.75rem 1rem",
              fontSize: "1.02rem",
              fontWeight: "bold",
              color: activeTab === "class-teacher-hub" ? "var(--color-navy-blue)" : "var(--color-gray-500)",
              borderBottom: activeTab === "class-teacher-hub" ? "3px solid var(--color-primary-green)" : "3px solid transparent",
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              gap: "0.5rem"
            }}
          >
            <FiUserCheck /> Class Teacher Hub
          </button>
        )}

        <button
          onClick={() => setActiveTab("attendance-hub")}
          style={{
            background: "none",
            border: "none",
            padding: "0.75rem 1rem",
            fontSize: "1.02rem",
            fontWeight: "bold",
            color: activeTab === "attendance-hub" ? "var(--color-navy-blue)" : "var(--color-gray-500)",
            borderBottom: activeTab === "attendance-hub" ? "3px solid var(--color-primary-green)" : "3px solid transparent",
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            gap: "0.5rem"
          }}
        >
          <FiCalendar /> Daily Class Attendance Roll Call
        </button>

        <button
          onClick={() => setActiveTab("elearning-studio")}
          style={{
            background: "none",
            border: "none",
            padding: "0.75rem 1rem",
            fontSize: "1.02rem",
            fontWeight: "bold",
            color: activeTab === "elearning-studio" ? "var(--color-navy-blue)" : "var(--color-gray-500)",
            borderBottom: activeTab === "elearning-studio" ? "3px solid var(--color-primary-green)" : "3px solid transparent",
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            gap: "0.5rem"
          }}
        >
          <FiCpu /> Exam Bank &amp; Strict CBT Studio
        </button>
      </div>

      {/* ========================================================================= */}
      {/* MODE 1: SUBJECT TEACHER SCORE ENTRY */}
      {/* ========================================================================= */}
      {activeTab === "subject-scores" && (
        <div>
          {/* Allocation Selector */}
          <div style={{ background: "var(--color-white)", padding: "1.5rem", borderRadius: "var(--radius-lg)", marginBottom: "2rem", border: "1px solid var(--color-gray-200)", boxShadow: "var(--shadow-sm)" }}>
            <label className="form-label" style={{ fontSize: "1rem", color: "var(--color-navy-blue)" }}>
              Select Assigned Class Arm & Subject:
            </label>
            <select
              className="form-input"
              value={selectedAllocationId}
              onChange={(e) => setSelectedAllocationId(e.target.value)}
              style={{ maxWidth: "500px", fontWeight: "600" }}
            >
              {dashboardData?.subjectAllocations?.map((alloc: any) => (
                <option key={alloc.id} value={alloc.id.toString()}>
                  {alloc.Class?.ClassName} — {alloc.Subject?.SubjectName} ({alloc.Subject?.ClassLevel})
                </option>
              ))}
            </select>
          </div>

          {loadingStudents ? (
            <div style={{ background: "var(--color-white)", padding: "3rem", borderRadius: "var(--radius-lg)", textAlign: "center", color: "var(--color-gray-500)" }}>
              Loading enrolled students & score sheets...
            </div>
          ) : !selectedAllocation ? (
            <div style={{ background: "var(--bg-card)", padding: "3rem", borderRadius: "var(--radius-lg)", textAlign: "center", color: "var(--text-muted)", border: "1px solid var(--border-subtle)" }}>
              No subject allocations found for your account. Please contact School Admin.
            </div>
          ) : (
            <div style={{ background: "var(--bg-card)", borderRadius: "var(--radius-lg)", padding: "1.5rem", border: "1px solid var(--border-primary)", boxShadow: "var(--shadow-sm)" }}>
              {/* Header Bar */}
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: "2px solid var(--border-subtle)", paddingBottom: "1rem", marginBottom: "1.5rem", flexWrap: "wrap", gap: "1rem" }}>
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                    <h3 style={{ color: "var(--text-heading)", margin: 0 }}>
                      {selectedAllocation.Subject?.SubjectName}
                    </h3>
                    <span style={{ background: "var(--status-info-bg)", color: "var(--status-info-text)", border: "1px solid var(--status-info-border)", padding: "0.2rem 0.6rem", borderRadius: "var(--radius-full)", fontSize: "0.85rem", fontWeight: "bold" }}>
                      {selectedAllocation.Class?.ClassName}
                    </span>
                  </div>
                  <p style={{ color: "var(--text-muted)", fontSize: "0.85rem", margin: "0.25rem 0 0 0" }}>
                    Class Teacher for this Class: <strong>{selectedAllocation.Class?.FormMaster?.Email || "Not yet assigned"}</strong>
                  </p>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    onClick={handleDownloadTemplate}
                    disabled={savingScores}
                    className="btn btn-outline"
                    style={{ padding: "0.4rem 0.75rem", fontSize: "0.82rem", display: "inline-flex", alignItems: "center", gap: "0.3rem" }}
                    title="Download class list CSV template"
                  >
                    <FiDownload /> Template CSV
                  </button>

                  {!isSubjectSubmitted && !isTermLocked && (
                    <label
                      className="btn btn-outline"
                      style={{
                        padding: "0.4rem 0.75rem",
                        fontSize: "0.82rem",
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "0.3rem",
                        cursor: "pointer",
                      }}
                      title="Upload a CSV file to preview scores before saving"
                    >
                      <FiUploadCloud /> Import CSV
                      <input
                        type="file"
                        accept=".csv"
                        onChange={handleStageCsvUpload}
                        style={{ display: "none" }}
                        disabled={savingScores}
                      />
                    </label>
                  )}

                  {!isSubjectSubmitted && !isTermLocked && subjectStudents.length > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={() => handleOpenCbtSyncModal()}
                        disabled={savingScores}
                        className="btn btn-outline"
                        style={{
                          padding: "0.4rem 0.75rem",
                          fontSize: "0.82rem",
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "0.3rem",
                        }}
                        title="Import students' completed practice/mock CBT quiz scores into Continuous Assessment (CA)"
                      >
                        <FiCpu /> Import Mock Quiz &rarr; CA
                      </button>

                      <button
                        type="button"
                        onClick={() => handleOpenOfficialExamSyncModal()}
                        disabled={savingScores}
                        className="btn btn-outline"
                        style={{
                          padding: "0.4rem 0.75rem",
                          fontSize: "0.82rem",
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "0.3rem",
                          color: "var(--status-success-text)",
                          borderColor: "var(--status-success-border)",
                        }}
                        title="Import official scheduled CBT Examination scores directly into Exam Score or CA"
                      >
                        <FiAward /> Import Official CBT Exam
                      </button>
                    </>
                  )}

                  {isSubjectSubmitted ? (
                    <span style={{ background: "var(--status-success-bg)", color: "var(--status-success-text)", border: "1px solid var(--status-success-border)", padding: "0.4rem 0.8rem", borderRadius: "var(--radius-full)", fontSize: "0.85rem", fontWeight: "bold", display: "flex", alignItems: "center", gap: "0.35rem" }}>
                      <FiCheckCircle /> Submitted to Class Teacher
                    </span>
                  ) : (
                    <span style={{ background: "var(--status-warning-bg)", color: "var(--status-warning-text)", border: "1px solid var(--status-warning-border)", padding: "0.4rem 0.8rem", borderRadius: "var(--radius-full)", fontSize: "0.85rem", fontWeight: "bold", display: "flex", alignItems: "center", gap: "0.35rem" }}>
                      <FiClock /> Draft in Progress
                    </span>
                  )}
                </div>
              </div>

              {/* Section B.4.3 Staged Import Preview Panel */}
              {stagedBatch && (
                <div
                  style={{
                    background: "var(--bg-secondary)",
                    border: "1.5px solid var(--status-info-border)",
                    borderRadius: "var(--radius-md)",
                    padding: "1.25rem",
                    marginBottom: "1.5rem",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.75rem", flexWrap: "wrap", gap: "0.5rem" }}>
                    <div>
                      <h4 style={{ margin: 0, color: "var(--text-heading)" }}>
                        Staged Import Preview — {stagedBatch.rowCount} Row(s) · {stagedBatch.errorCount} Error(s)
                      </h4>
                      {isStaleImportTemplate && (
                        <div style={{ color: "var(--status-warning-text)", fontSize: "0.82rem", fontWeight: 700, marginTop: "0.2rem" }}>
                          ⚠️ Stale Template Warning: This file was exported from an older sheet version. Please review carefully before committing.
                        </div>
                      )}
                    </div>
                    <div style={{ display: "flex", gap: "0.5rem" }}>
                      <button
                        type="button"
                        onClick={() => setStagedBatch(null)}
                        className="btn btn-outline"
                        style={{ padding: "0.35rem 0.75rem", fontSize: "0.8rem" }}
                      >
                        Discard Preview
                      </button>
                      <button
                        type="button"
                        onClick={handleCommitImportBatch}
                        disabled={savingScores || stagedBatch.errorCount > 0}
                        className="btn btn-primary"
                        style={{ padding: "0.35rem 0.85rem", fontSize: "0.8rem" }}
                      >
                        {stagedBatch.errorCount > 0
                          ? `Blocked (${stagedBatch.errorCount} Error(s))`
                          : "Commit Import to Sheet"}
                      </button>
                    </div>
                  </div>

                  <div style={{ overflowX: "auto", maxHeight: "260px" }}>
                    <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.84rem" }}>
                      <thead>
                        <tr style={{ background: "var(--bg-tertiary)", color: "var(--text-heading)" }}>
                          <th style={{ padding: "0.5rem", textAlign: "left" }}>Row</th>
                          <th style={{ padding: "0.5rem", textAlign: "left" }}>WOFS Student ID</th>
                          <th style={{ padding: "0.5rem", textAlign: "center" }}>Incoming CA</th>
                          <th style={{ padding: "0.5rem", textAlign: "center" }}>
                            {examConfig.examMode === "HYBRID" ? "Incoming Paper 2 Theory" : "Incoming Exam"}
                          </th>
                          <th style={{ padding: "0.5rem", textAlign: "center" }}>Status</th>
                          <th style={{ padding: "0.5rem", textAlign: "center" }}>Diff</th>
                          <th style={{ padding: "0.5rem", textAlign: "left" }}>Validation</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(stagedBatch.rows || []).map((r: any) => (
                          <tr key={r.id} style={{ borderBottom: "1px solid var(--border-primary)", background: r.error ? "var(--status-error-bg)" : "var(--bg-card)" }}>
                            <td style={{ padding: "0.5rem" }}>#{r.rowNumber}</td>
                            <td style={{ padding: "0.5rem", fontFamily: "monospace", fontWeight: 700 }}>{r.admissionNo}</td>
                            <td style={{ padding: "0.5rem", textAlign: "center" }}>{r.caTenths !== null ? r.caTenths / 10 : "—"}</td>
                            <td style={{ padding: "0.5rem", textAlign: "center" }}>{r.examTenths !== null ? r.examTenths / 10 : "—"}</td>
                            <td style={{ padding: "0.5rem", textAlign: "center", fontWeight: 600 }}>{r.status}</td>
                            <td style={{ padding: "0.5rem", textAlign: "center", color: r.changes ? "var(--status-info-text)" : "var(--text-muted)", fontWeight: 600 }}>
                              {r.changes ? "Changed" : "Unchanged"}
                            </td>
                            <td style={{ padding: "0.5rem", color: r.error ? "var(--status-error-text)" : "var(--status-success-text)", fontWeight: 600 }}>
                              {r.error || "✓ Valid"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Examination Mode Banner (Read-only for teachers; Admin/Exam Officer configurable) */}
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: "0.75rem",
                  background:
                    examConfig.examMode === "HYBRID"
                      ? "var(--status-info-bg)"
                      : "var(--bg-secondary)",
                  border:
                    examConfig.examMode === "HYBRID"
                      ? "1px solid var(--status-info-border)"
                      : "1px solid var(--border-subtle)",
                  borderRadius: "var(--radius-sm)",
                  padding: "0.75rem 1rem",
                  marginBottom: "1rem",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "0.6rem", flexWrap: "wrap" }}>
                  <span
                    style={{
                      fontWeight: 800,
                      fontSize: "0.85rem",
                      color:
                        examConfig.examMode === "HYBRID"
                          ? "var(--status-info-text)"
                          : "var(--text-heading)",
                    }}
                  >
                    {examConfig.examMode === "HYBRID"
                      ? `Hybrid Examination: CBT Objective (/${examConfig.examCbtMaxTenths / 10}) + Paper 2 Theory (/${examConfig.examTheoryMaxTenths / 10})`
                      : "Combined Examination /60"}
                  </span>
                  <span style={{ fontSize: "0.78rem", color: "var(--text-secondary)" }}>
                    {examConfig.examMode === "HYBRID"
                      ? "CBT scores are synced read-only from official CBT attempts; enter handwritten Paper 2 Theory marks below. Retakes never overwrite Theory."
                      : "Single combined examination mark out of 60."}
                  </span>
                </div>
                {canConfigureExamMode && !isTermLocked && (
                  <button
                    type="button"
                    onClick={() => {
                      setModeDraftType(examConfig.examMode);
                      setModeDraftCbtMax(examConfig.examCbtMaxTenths / 10);
                      setModeImpactWarning(null);
                      setShowExamModeModal(true);
                    }}
                    className="btn btn-outline"
                    style={{ padding: "0.3rem 0.7rem", fontSize: "0.78rem" }}
                  >
                    Configure Exam Mode
                  </button>
                )}
              </div>

              {/* Scores Entry Table */}
              {subjectStudents.length === 0 ? (
                <div style={{ padding: "3rem", textAlign: "center", color: "var(--color-gray-500)" }}>
                  No students currently enrolled in {selectedAllocation.Class?.ClassName}.
                </div>
              ) : (
                <div style={{ overflowX: "auto" }}>
                  <table className="responsive-table" style={{ width: "100%", borderCollapse: "collapse", marginBottom: "1.5rem" }}>
                    <thead>
                      <tr style={{ background: "var(--color-gray-50)", borderBottom: "2px solid var(--color-gray-200)" }}>
                        <th style={{ padding: "1rem", textAlign: "left" }}>WOFS Student ID</th>
                        <th style={{ padding: "1rem", textAlign: "left" }}>Student Name</th>
                        <th style={{ padding: "1rem", textAlign: "center", width: "120px" }}>CA (Max 40)</th>
                        {examConfig.examMode === "HYBRID" ? (
                          <>
                            <th style={{ padding: "1rem", textAlign: "center", width: "130px" }}>
                              CBT Obj (/{examConfig.examCbtMaxTenths / 10})
                            </th>
                            <th style={{ padding: "1rem", textAlign: "center", width: "140px" }}>
                              Paper 2 Theory (/{examConfig.examTheoryMaxTenths / 10})
                            </th>
                            <th style={{ padding: "1rem", textAlign: "center", width: "135px" }}>
                              Exam Total (/60)
                            </th>
                          </>
                        ) : (
                          <th style={{ padding: "1rem", textAlign: "center", width: "140px" }}>Exam Score (Max 60)</th>
                        )}
                        <th style={{ padding: "1rem", textAlign: "center", width: "95px" }}>Total (100)</th>
                        <th style={{ padding: "1rem", textAlign: "center", width: "95px" }}>Grade</th>
                        <th style={{ padding: "1rem", textAlign: "left", width: "160px" }}>Status / Remark</th>
                      </tr>
                    </thead>
                    <tbody>
                      {subjectStudents.map((student) => {
                        const resRow = student.Results?.[0];
                        const isHybrid = examConfig.examMode === "HYBRID";
                        const caTenths = toScoreTenths(scoreInputs[student.StudentID]?.ca ?? "");
                        const caVal = caTenths !== null ? caTenths / 10 : 0;

                        if (isHybrid) {
                          const cbtTenths =
                            resRow?.ExamCbtTenths !== null && resRow?.ExamCbtTenths !== undefined
                              ? resRow.ExamCbtTenths
                              : null;
                          const theoryTenths = toScoreTenths(
                            scoreInputs[student.StudentID]?.theory ?? ""
                          );
                          const outcome = computeHybridExamOutcome({
                            examMode: "HYBRID",
                            cbtTenths,
                            theoryTenths,
                            cbtMaxTenths: examConfig.examCbtMaxTenths,
                            theoryMaxTenths: examConfig.examTheoryMaxTenths,
                            scoreStatus: resRow?.Status || "ENTERED",
                          });
                          const theoryMaxMarks = examConfig.examTheoryMaxTenths / 10;
                          const cbtMaxMarks = examConfig.examCbtMaxTenths / 10;
                          const isComplete = outcome.valid && outcome.isComplete && outcome.examScoreTenths !== null;
                          const finalExamVal = isComplete ? (outcome.examScoreTenths as number) / 10 : null;
                          const totalVal = isComplete
                            ? Math.min(100, Number((caVal + (finalExamVal ?? 0)).toFixed(1)))
                            : null;
                          const gradeInfo = isComplete && totalVal !== null
                            ? calculateGrade(
                                totalVal,
                                resolveGradeBandsForLevel(selectedAllocation?.Class?.Level)
                              )
                            : {
                                grade: !outcome.valid ? "ERR" : "INC",
                                remark: !outcome.valid
                                  ? outcome.error || "Invalid score"
                                  : cbtTenths !== null && theoryTenths === null
                                  ? "Pending Paper 2 Theory"
                                  : cbtTenths === null && theoryTenths !== null
                                  ? "Pending CBT Objective"
                                  : "Pending Exam",
                              };

                          return (
                            <tr key={student.StudentID} style={{ borderBottom: "1px solid var(--color-gray-200)" }}>
                              <td data-label="WOFS Student ID" style={{ padding: "0.9rem", fontFamily: "monospace", fontWeight: "bold", color: "var(--color-navy-blue)" }}>
                                {student.AdmissionNo}
                              </td>
                              <td data-label="Student Name" style={{ padding: "0.9rem", fontWeight: "600" }}>
                                {student.PreferredName || student.User?.Email}
                              </td>
                              <td data-label="CA Score" style={{ padding: "0.75rem", textAlign: "center" }}>
                                <input
                                  type="number"
                                  min={0}
                                  max={40}
                                  step={0.5}
                                  disabled={isTermLocked || isSubjectSubmitted}
                                  className="form-input"
                                  style={{ width: "84px", textAlign: "center", fontWeight: "bold", margin: "0 auto" }}
                                  value={scoreInputs[student.StudentID]?.ca ?? ""}
                                  onChange={(e) => handleScoreChange(student.StudentID, "ca", e.target.value)}
                                  placeholder="0 - 40"
                                />
                              </td>
                              <td data-label="CBT Objective" style={{ padding: "0.75rem", textAlign: "center" }}>
                                <div
                                  style={{
                                    display: "inline-flex",
                                    flexDirection: "column",
                                    alignItems: "center",
                                    padding: "0.35rem 0.65rem",
                                    borderRadius: "var(--radius-sm)",
                                    background: cbtTenths !== null ? "var(--status-info-bg)" : "var(--bg-secondary)",
                                    border: "1px solid var(--border-subtle)",
                                    minWidth: "82px",
                                  }}
                                  title={
                                    resRow?.LastCbtSyncAt
                                      ? `Synced from CBT Exam on ${new Date(resRow.LastCbtSyncAt).toLocaleString()}`
                                      : "Imported via Official CBT Exam Sync (read-only)"
                                  }
                                >
                                  <strong style={{ color: cbtTenths !== null ? "var(--status-info-text)" : "var(--text-muted)", fontSize: "0.9rem" }}>
                                    {cbtTenths !== null ? `${cbtTenths / 10} / ${cbtMaxMarks}` : "Pending"}
                                  </strong>
                                  <span style={{ fontSize: "0.68rem", color: "var(--text-muted)" }}>
                                    {resRow?.LastCbtSyncAt ? "Synced" : "Awaiting CBT"}
                                  </span>
                                  {canConfigureExamMode && !isTermLocked && !isSubjectSubmitted && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setOverrideTargetStudent(student);
                                        setOverrideCbtScoreInput(cbtTenths !== null ? String(cbtTenths / 10) : "");
                                        setOverrideReasonInput("");
                                      }}
                                      style={{
                                        marginTop: "0.2rem",
                                        fontSize: "0.65rem",
                                        fontWeight: 700,
                                        background: "transparent",
                                        border: "none",
                                        color: "var(--color-navy-blue)",
                                        cursor: "pointer",
                                        textDecoration: "underline",
                                        padding: 0,
                                      }}
                                    >
                                      Override
                                    </button>
                                  )}
                                </div>
                              </td>
                              <td data-label="Paper 2 Theory" style={{ padding: "0.75rem", textAlign: "center" }}>
                                <input
                                  type="number"
                                  min={0}
                                  max={theoryMaxMarks}
                                  step={0.5}
                                  disabled={isTermLocked || isSubjectSubmitted}
                                  className="form-input"
                                  style={{
                                    width: "92px",
                                    textAlign: "center",
                                    fontWeight: "bold",
                                    margin: "0 auto",
                                    borderColor: !outcome.valid ? "var(--status-error-border)" : undefined,
                                  }}
                                  value={scoreInputs[student.StudentID]?.theory ?? ""}
                                  onChange={(e) => handleScoreChange(student.StudentID, "theory", e.target.value)}
                                  placeholder={`0 - ${theoryMaxMarks}`}
                                />
                              </td>
                              <td data-label="Exam Total" style={{ padding: "0.75rem", textAlign: "center" }}>
                                {isComplete && finalExamVal !== null ? (
                                  <div style={{ fontWeight: 800, color: "var(--status-success-text)" }}>
                                    {finalExamVal} / 60
                                  </div>
                                ) : !outcome.valid ? (
                                  <div style={{ fontSize: "0.76rem", fontWeight: 700, color: "var(--status-error-text)" }}>
                                    Exceeds max
                                  </div>
                                ) : cbtTenths !== null ? (
                                  <div style={{ fontSize: "0.76rem", color: "var(--status-warning-text)", fontWeight: 700 }}>
                                    Provisional {cbtTenths / 10}
                                    <div style={{ fontSize: "0.68rem", fontWeight: 500 }}>Pending Theory</div>
                                  </div>
                                ) : (
                                  <span style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>Pending</span>
                                )}
                              </td>
                              <td data-label="Total" style={{ padding: "0.9rem", textAlign: "center", fontWeight: "bold", fontSize: "1.02rem", color: "var(--color-navy-blue)" }}>
                                {totalVal !== null ? totalVal : "—"}
                              </td>
                              <td data-label="Grade" style={{ padding: "0.9rem", textAlign: "center" }}>
                                <span
                                  style={{
                                    padding: "0.2rem 0.6rem",
                                    borderRadius: "var(--radius-full)",
                                    fontSize: "0.8rem",
                                    fontWeight: "bold",
                                    background:
                                      gradeInfo.grade === "INC"
                                        ? "var(--status-warning-bg)"
                                        : gradeInfo.grade === "ERR"
                                        ? "var(--status-error-bg)"
                                        : gradeInfo.grade.startsWith("A") || gradeInfo.grade.startsWith("B")
                                        ? "var(--status-success-bg)"
                                        : gradeInfo.grade.startsWith("C")
                                        ? "var(--status-info-bg)"
                                        : "var(--status-error-bg)",
                                    color:
                                      gradeInfo.grade === "INC"
                                        ? "var(--status-warning-text)"
                                        : gradeInfo.grade === "ERR"
                                        ? "var(--status-error-text)"
                                        : gradeInfo.grade.startsWith("A") || gradeInfo.grade.startsWith("B")
                                        ? "var(--status-success-text)"
                                        : gradeInfo.grade.startsWith("C")
                                        ? "var(--status-info-text)"
                                        : "var(--status-error-text)",
                                  }}
                                >
                                  {gradeInfo.grade}
                                </span>
                              </td>
                              <td data-label="Remark" style={{ padding: "0.9rem", fontSize: "0.82rem", color: "var(--text-secondary)" }}>
                                {gradeInfo.remark}
                              </td>
                            </tr>
                          );
                        }

                        const examVal = parseFloat(scoreInputs[student.StudentID]?.exam || "0") || 0;
                        const totalVal = Math.min(100, caVal + examVal);
                        const { grade, remark } = calculateGrade(
                          totalVal,
                          resolveGradeBandsForLevel(selectedAllocation?.Class?.Level)
                        );

                        return (
                          <tr key={student.StudentID} style={{ borderBottom: "1px solid var(--color-gray-200)" }}>
                            <td data-label="WOFS Student ID" style={{ padding: "1rem", fontFamily: "monospace", fontWeight: "bold", color: "var(--color-navy-blue)" }}>
                              {student.AdmissionNo}
                            </td>
                            <td data-label="Student Name" style={{ padding: "1rem", fontWeight: "600" }}>
                              {student.PreferredName || student.User?.Email}
                            </td>
                            <td data-label="CA Score" style={{ padding: "0.75rem 1rem", textAlign: "center" }}>
                              <input
                                type="number"
                                min={0}
                                max={40}
                                step={1}
                                disabled={isTermLocked || isSubjectSubmitted}
                                className="form-input"
                                style={{ width: "90px", textAlign: "center", fontWeight: "bold", margin: "0 auto" }}
                                value={scoreInputs[student.StudentID]?.ca ?? ""}
                                onChange={(e) => handleScoreChange(student.StudentID, "ca", e.target.value)}
                                placeholder="0 - 40"
                              />
                            </td>
                            <td data-label="Exam Score" style={{ padding: "0.75rem 1rem", textAlign: "center" }}>
                              <input
                                type="number"
                                min={0}
                                max={60}
                                step={1}
                                disabled={isTermLocked || isSubjectSubmitted}
                                className="form-input"
                                style={{ width: "90px", textAlign: "center", fontWeight: "bold", margin: "0 auto" }}
                                value={scoreInputs[student.StudentID]?.exam ?? ""}
                                onChange={(e) => handleScoreChange(student.StudentID, "exam", e.target.value)}
                                placeholder="0 - 60"
                              />
                            </td>
                            <td data-label="Total" style={{ padding: "1rem", textAlign: "center", fontWeight: "bold", fontSize: "1.05rem", color: "var(--color-navy-blue)" }}>
                              {totalVal}
                            </td>
                            <td data-label="Grade" style={{ padding: "1rem", textAlign: "center" }}>
                              <span style={{
                                padding: "0.2rem 0.6rem",
                                borderRadius: "var(--radius-full)",
                                fontSize: "0.85rem",
                                fontWeight: "bold",
                                background: grade.startsWith("A") || grade.startsWith("B") ? "var(--status-success-bg)" : grade.startsWith("C") ? "var(--status-info-bg)" : grade.startsWith("D") || grade.startsWith("E") ? "var(--status-warning-bg)" : "var(--status-error-bg)",
                                color: grade.startsWith("A") || grade.startsWith("B") ? "var(--status-success-text)" : grade.startsWith("C") ? "var(--status-info-text)" : grade.startsWith("D") || grade.startsWith("E") ? "var(--status-warning-text)" : "var(--status-error-text)"
                              }}>
                                {grade}
                              </span>
                            </td>
                            <td data-label="Remark" style={{ padding: "1rem", fontSize: "0.85rem", color: "var(--text-secondary)" }}>
                              {remark}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Action Buttons */}
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "1rem", borderTop: "2px solid var(--border-subtle)", paddingTop: "1.5rem" }}>
                <div style={{ color: "var(--text-muted)", fontSize: "0.85rem" }}>
                  {isTermLocked ? "⚠️ Score entry is locked by administration." : "Auto-calculated grades match WAEC / Nigerian grading standards."}
                </div>

                <div style={{ display: "flex", gap: "1rem", flexWrap: "wrap" }}>
                  {isSubjectSubmitted && !isTermLocked && (
                    <button
                      onClick={handleRequestUnlock}
                      disabled={savingScores}
                      className="btn btn-outline"
                      style={{ display: "flex", alignItems: "center", gap: "0.5rem", borderColor: "var(--status-warning-border)", color: "var(--status-warning-text)" }}
                    >
                      <FiLock /> Request Sheet Unlock (2-Person Rule)
                    </button>
                  )}

                  <button
                    onClick={handleSaveDraft}
                    disabled={isTermLocked || savingScores || isSubjectSubmitted}
                    className="btn btn-outline"
                    style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}
                  >
                    <FiSave /> Save Draft
                  </button>

                  <button
                    onClick={handleSubmitToFormMaster}
                    disabled={isTermLocked || savingScores || isSubjectSubmitted || subjectStudents.length === 0}
                    className="btn btn-primary"
                    style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}
                  >
                    <FiSend /> {isSubjectSubmitted ? "Submitted to Class Teacher" : "Submit to Class Teacher"}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODE 2: CLASS TEACHER COMPILATION & REMARKS HUB */}
      {/* ========================================================================= */}
      {activeTab === "class-teacher-hub" && dashboardData?.isFormMaster && (
        <div style={{ display: "flex", flexDirection: "column", gap: "2rem" }}>
          {dashboardData.formMasterClasses.map((cls: any) => {
            const totalAssignedSubjects = cls.TeacherMaps?.length || 0;
            const submittedSubjects = cls.SubjectSubmissions?.length || 0;
            const isAllSubmitted = totalAssignedSubjects > 0 && submittedSubjects >= totalAssignedSubjects;

            return (
              <div
                key={cls.ClassID}
                style={{
                  background: "var(--color-white)",
                  borderRadius: "var(--radius-lg)",
                  padding: "2rem",
                  border: "1px solid var(--color-gray-200)",
                  boxShadow: "var(--shadow-sm)"
                }}
              >
                {/* Class Arm Header */}
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: "2px solid var(--color-gray-100)", paddingBottom: "1rem", marginBottom: "1.5rem", flexWrap: "wrap", gap: "1rem" }}>
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                      <h2 style={{ color: "var(--color-navy-blue)", margin: 0 }}>
                        {cls.ClassName} — Class Teacher Review
                      </h2>
                      <span style={{ background: "var(--status-success-bg)", color: "var(--status-success-text)", border: "1px solid var(--status-success-border)", padding: "0.2rem 0.6rem", borderRadius: "var(--radius-full)", fontSize: "0.85rem", fontWeight: "bold" }}>
                        {cls.Students?.length || 0} Students Enrolled
                      </span>
                    </div>
                    <p style={{ color: "var(--color-gray-500)", margin: "0.25rem 0 0 0", fontSize: "0.9rem" }}>
                      Review subject scores submitted by teachers, add Class Teacher remarks, and send to Admin for publishing.
                    </p>
                  </div>

                  <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap" }}>
                    <button
                      type="button"
                      onClick={() => {
                        setSyncClassId(cls.ClassID);
                        setShowSyncModal(true);
                      }}
                      className="btn"
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "0.5rem",
                        background: "var(--status-success-bg)",
                        color: "var(--status-success-text)",
                        border: "1px solid var(--status-success-border)",
                      }}
                      title={`Upload PDF class list specifically for ${cls.ClassName}`}
                    >
                      <FiUploadCloud /> Sync Class List (PDF)
                    </button>

                    <Link
                      href={`/portal/broadsheet/${cls.ClassID}`}
                      target="_blank"
                      className="btn btn-outline"
                      style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}
                    >
                      <FiPrinter /> Print Class Result Sheet
                    </Link>

                    <button
                      onClick={() => handleSubmitClassToAdmin(cls.ClassID, cls.ClassName)}
                      disabled={loading}
                      className="btn btn-primary"
                      style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}
                    >
                      <FiCheckCircle /> Submit Class to Admin
                    </button>
                  </div>
                </div>

                {/* Subject Submission Checklist Tracker */}
                <div style={{ background: "var(--bg-secondary)", padding: "1.25rem", borderRadius: "var(--radius-md)", marginBottom: "1.5rem", border: "1px solid var(--border-primary)" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.75rem" }}>
                    <h4 style={{ margin: 0, color: "var(--text-heading)" }}>
                      Subject Score Submission Status ({submittedSubjects}/{totalAssignedSubjects})
                    </h4>
                    {isAllSubmitted ? (
                      <span style={{ color: "var(--status-success-text)", fontWeight: "bold", fontSize: "0.85rem" }}>
                        ✅ All Subjects Submitted!
                      </span>
                    ) : (
                      <span style={{ color: "var(--status-warning-text)", fontSize: "0.85rem" }}>
                        ⏳ Awaiting Remaining Subjects
                      </span>
                    )}
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 220px), 1fr))", gap: "0.75rem" }}>
                    {cls.TeacherMaps?.map((map: any) => {
                      const isSub = cls.SubjectSubmissions?.some((s: any) => s.SubjectID === map.SubjectID);
                      return (
                        <div
                          key={map.id}
                          style={{
                            background: "var(--bg-card)",
                            border: `1px solid ${isSub ? "var(--status-success-border)" : "var(--status-warning-border)"}`,
                            borderRadius: "var(--radius-sm)",
                            padding: "0.5rem 0.75rem",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            fontSize: "0.85rem"
                          }}
                        >
                          <div>
                            <strong>{map.Subject?.SubjectName}</strong>
                            <div style={{ color: "var(--text-muted)", fontSize: "0.75rem" }}>
                              {map.Teacher?.Email?.split('@')[0]}
                            </div>
                          </div>
                          <span style={{
                            fontSize: "0.75rem",
                            fontWeight: "bold",
                            color: isSub ? "var(--status-success-text)" : "var(--status-warning-text)"
                          }}>
                            {isSub ? "Submitted" : "Pending"}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Students Review & Remarks Roster */}
                <h4 style={{ color: "var(--color-navy-blue)", marginBottom: "1rem" }}>
                  Student Performance &amp; Class Teacher Remarks
                </h4>

                <div style={{ overflowX: "auto" }}>
                  <table className="responsive-table" style={{ width: "100%", borderCollapse: "collapse" }}>
                    <thead>
                      <tr style={{ background: "var(--color-gray-50)", borderBottom: "2px solid var(--color-gray-200)" }}>
                        <th style={{ padding: "1rem", textAlign: "left" }}>WOFS Student ID</th>
                        <th style={{ padding: "1rem", textAlign: "left" }}>Student Name</th>
                        <th style={{ padding: "1rem", textAlign: "center" }}>Subjects Taken</th>
                        <th style={{ padding: "1rem", textAlign: "center" }}>Total Score</th>
                        <th style={{ padding: "1rem", textAlign: "left" }}>Class Teacher Remark</th>
                        <th style={{ padding: "1rem", textAlign: "right" }}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {cls.Students?.map((student: any) => {
                        const results = student.Results || [];
                        const totalScore = results.reduce((acc: number, r: any) => acc + (r.TotalScore || 0), 0);
                        const report = student.FormMasterReports?.[0];

                        return (
                          <tr key={student.StudentID} style={{ borderBottom: "1px solid var(--color-gray-200)" }}>
                            <td data-label="WOFS Student ID" style={{ padding: "1rem", fontFamily: "monospace", fontWeight: "bold" }}>
                              {student.AdmissionNo}
                            </td>
                            <td data-label="Student Name" style={{ padding: "1rem", fontWeight: "600", color: "var(--color-navy-blue)" }}>
                              {student.PreferredName || student.AdmissionNo}
                            </td>
                            <td data-label="Subjects" style={{ padding: "1rem", textAlign: "center" }}>
                              {results.length} subjects
                            </td>
                            <td data-label="Total Score" style={{ padding: "1rem", textAlign: "center", fontWeight: "bold", color: "var(--color-primary-green)" }}>
                              {totalScore}
                            </td>
                            <td data-label="Remark" style={{ padding: "1rem", fontSize: "0.85rem", color: "var(--color-gray-700)" }}>
                              {report?.FormMasterRemark || (
                                <span style={{ color: "var(--color-gray-400)", fontStyle: "italic" }}>
                                  No remarks entered yet
                                </span>
                              )}
                            </td>
                            <td data-label="Actions" style={{ padding: "1rem", textAlign: "right" }}>
                              <button
                                onClick={() => openFormMasterModal(student)}
                                className="btn btn-outline"
                                style={{ padding: "0.4rem 0.8rem", fontSize: "0.85rem", display: "inline-flex", alignItems: "center", gap: "0.25rem" }}
                              >
                                <FiStar /> Edit Remarks
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODE 3: DAILY CLASS ATTENDANCE ROLL CALL */}
      {/* ========================================================================= */}
      {activeTab === "attendance-hub" && (
        <div
          style={{
            background: "var(--color-white)",
            borderRadius: "var(--radius-lg)",
            padding: "2rem",
            border: "1px solid var(--color-gray-200)",
            boxShadow: "var(--shadow-sm)",
          }}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: "1rem",
              borderBottom: "2px solid var(--color-gray-100)",
              paddingBottom: "1.25rem",
              marginBottom: "1.5rem",
            }}
          >
            <div>
              <h2 style={{ color: "var(--color-navy-blue)", margin: "0 0 0.25rem 0", display: "flex", alignItems: "center", gap: "0.5rem" }}>
                <FiCalendar color="var(--color-primary-green)" /> Daily Class Attendance Roll Call
              </h2>
              <p style={{ color: "var(--color-gray-500)", margin: 0, fontSize: "0.9rem" }}>
                Mark daily roll call for your assigned class. Marking a student <strong>Absent</strong> automatically dispatches an email alert to their parent/guardian.
              </p>
            </div>

            <div style={{ display: "flex", gap: "0.75rem", alignItems: "center", flexWrap: "wrap" }}>
              <div>
                <label style={{ display: "block", fontSize: "0.75rem", fontWeight: 700, color: "var(--text-label)", textTransform: "uppercase", marginBottom: "0.2rem" }}>
                  Class Arm
                </label>
                <select
                  className="form-input"
                  value={selectedAllocationId}
                  onChange={(e) => setSelectedAllocationId(e.target.value)}
                  style={{ minWidth: "220px", padding: "0.5rem 0.75rem", fontWeight: 600 }}
                >
                  {dashboardData?.subjectAllocations?.map((alloc: any) => (
                    <option key={alloc.id} value={alloc.id.toString()}>
                      {alloc.Class?.ClassName} ({alloc.Subject?.SubjectName})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label style={{ display: "block", fontSize: "0.75rem", fontWeight: 700, color: "var(--text-label)", textTransform: "uppercase", marginBottom: "0.2rem" }}>
                  Attendance Date
                </label>
                <input
                  type="date"
                  className="form-input"
                  value={attendanceDate}
                  onChange={(e) => setAttendanceDate(e.target.value)}
                  style={{ padding: "0.5rem 0.75rem", fontWeight: 600 }}
                />
              </div>
            </div>
          </div>

          {loadingAttendance || loadingStudents ? (
            <div style={{ padding: "2rem", textAlign: "center", color: "var(--text-muted)" }}>
              Loading class attendance roster...
            </div>
          ) : subjectStudents.length === 0 ? (
            <div style={{ padding: "2rem", textAlign: "center", color: "var(--text-muted)" }}>
              No students enrolled in this class arm.
            </div>
          ) : (
            <>
              <div style={{ overflowX: "auto" }}>
                <table className="responsive-table" style={{ width: "100%", borderCollapse: "collapse", marginBottom: "1.5rem" }}>
                  <thead>
                    <tr style={{ background: "var(--bg-secondary)", borderBottom: "2px solid var(--border-primary)" }}>
                      <th style={{ padding: "0.85rem", textAlign: "left" }}>WOFS Student ID</th>
                      <th style={{ padding: "0.85rem", textAlign: "left" }}>Student Name</th>
                      <th style={{ padding: "0.85rem", textAlign: "center", width: "200px" }}>Roll Call Status</th>
                      <th style={{ padding: "0.85rem", textAlign: "left" }}>Teacher Note / Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    {subjectStudents.map((st: any) => {
                      const currentStatus = attendanceMap[st.StudentID]?.status || "Present";
                      const currentNotes = attendanceMap[st.StudentID]?.notes || "";
                      return (
                        <tr key={st.StudentID} style={{ borderBottom: "1px solid var(--border-subtle)" }}>
                          <td style={{ padding: "0.85rem", fontFamily: "monospace", fontWeight: 700, color: "var(--text-heading)" }}>
                            {st.AdmissionNo}
                          </td>
                          <td style={{ padding: "0.85rem", fontWeight: 600 }}>
                            {st.PreferredName || `${st.FirstName || ""} ${st.LastName || ""}`.trim() || st.AdmissionNo}
                          </td>
                          <td style={{ padding: "0.85rem", textAlign: "center" }}>
                            <select
                              value={currentStatus}
                              onChange={(e) =>
                                setAttendanceMap((prev) => ({
                                  ...prev,
                                  [st.StudentID]: {
                                    ...prev[st.StudentID],
                                    status: e.target.value,
                                  },
                                }))
                              }
                              style={{
                                padding: "0.45rem 0.75rem",
                                borderRadius: "8px",
                                fontWeight: 700,
                                border: `1px solid ${
                                  currentStatus === "Present"
                                    ? "var(--status-success-border)"
                                    : currentStatus === "Absent"
                                    ? "var(--status-error-border)"
                                    : "var(--status-warning-border)"
                                }`,
                                background:
                                  currentStatus === "Present"
                                    ? "var(--status-success-bg)"
                                    : currentStatus === "Absent"
                                    ? "var(--status-error-bg)"
                                    : "var(--status-warning-bg)",
                                color:
                                  currentStatus === "Present"
                                    ? "var(--status-success-text)"
                                    : currentStatus === "Absent"
                                    ? "var(--status-error-text)"
                                    : "var(--status-warning-text)",
                              }}
                            >
                              <option value="Present">Present</option>
                              <option value="Late">Late</option>
                              <option value="Excused">Excused</option>
                              <option value="Absent">Absent (Alerts Parent)</option>
                            </select>
                          </td>
                          <td style={{ padding: "0.85rem" }}>
                            <input
                              type="text"
                              className="form-input"
                              placeholder="Optional note (e.g. Arrived on time / Medical excuse)"
                              value={currentNotes}
                              onChange={(e) =>
                                setAttendanceMap((prev) => ({
                                  ...prev,
                                  [st.StudentID]: {
                                    ...prev[st.StudentID],
                                    notes: e.target.value,
                                  },
                                }))
                              }
                              style={{ padding: "0.45rem 0.75rem", fontSize: "0.85rem" }}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <button
                  type="button"
                  onClick={handleSaveClassAttendance}
                  disabled={savingAttendance}
                  className="btn btn-primary"
                  style={{ display: "inline-flex", alignItems: "center", gap: "0.5rem" }}
                >
                  <FiSave /> {savingAttendance ? "Saving Roll Call..." : `Save Attendance for ${attendanceDate}`}
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODE 4: EXAM QUESTION BANK, SCANNER & STRICT CBT STUDIO (TRACK A)         */}
      {/* ========================================================================= */}
      {activeTab === "elearning-studio" && (
        <div style={{ maxWidth: "1080px" }}>
          <ExamBankAndSchedulerStudio
            mode="teacher"
            onApplyScoresToResultGrid={handleApplyStrictExamScores}
          />

          {/* Quick Single-Question Authoring */}
          <div
            style={{
              background: "var(--color-white)",
              borderRadius: "var(--radius-lg)",
              padding: "1.5rem",
              border: "1px solid var(--color-gray-200)",
              boxShadow: "var(--shadow-sm)",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.75rem", flexWrap: "wrap", gap: "0.5rem" }}>
              <h3 style={{ color: "var(--color-navy-blue)", margin: 0, display: "flex", alignItems: "center", gap: "0.5rem" }}>
                <FiCpu color="var(--color-primary-green)" /> Quick Manual CBT Question Authoring
              </h3>
              <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
                <select
                  className="form-input"
                  value={qBankScope}
                  onChange={(e) => setQBankScope(e.target.value as "OPEN_BANK" | "EXAM_ONLY")}
                  style={{ width: "auto", padding: "0.28rem 0.6rem", fontSize: "0.78rem", fontWeight: 700 }}
                >
                  <option value="EXAM_ONLY">Save to Confidential EXAM_ONLY Bank</option>
                  <option value="OPEN_BANK">Save to Student Practice OPEN_BANK</option>
                </select>
                <span style={{ fontSize: "0.75rem", fontWeight: 700, background: "var(--status-success-bg)", color: "var(--status-success-text)", border: "1px solid var(--status-success-border)", padding: "0.2rem 0.6rem", borderRadius: "999px" }}>
                  {customQuestions.length} School Questions
                </span>
              </div>
            </div>
            <p style={{ color: "var(--color-gray-600)", fontSize: "0.85rem", marginBottom: "1.25rem" }}>
              Questions published here are stored in the internal Word of Faith CBT bank and automatically served to students taking practice or mock CBT sessions.
            </p>

            <form onSubmit={handleCreateCustomQuestion} style={{ display: "flex", flexDirection: "column", gap: "0.85rem" }}>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem" }}>
                <div>
                  <label className="form-label" style={{ fontSize: "0.8rem" }}>Subject</label>
                  <select className="form-input" value={qSubject} onChange={(e) => setQSubject(e.target.value)}>
                    {SUBJECTS.map((s) => (
                      <option key={s} value={s}>{s.toUpperCase()}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="form-label" style={{ fontSize: "0.8rem" }}>Exam Standard</label>
                  <select className="form-input" value={qExamBody} onChange={(e) => setQExamBody(e.target.value)}>
                    {EXAM_TYPES.map((ex) => (
                      <option key={ex} value={ex}>{ex.toUpperCase()}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="form-label" style={{ fontSize: "0.8rem" }}>Curriculum Topic (Optional)</label>
                <input
                  type="text"
                  className="form-input"
                  placeholder="e.g. Quadratic Equations / Concord & Agreement"
                  value={qTopic}
                  onChange={(e) => setQTopic(e.target.value)}
                />
              </div>

              <div>
                <label className="form-label" style={{ fontSize: "0.8rem" }}>Question Stem *</label>
                <textarea
                  className="form-input"
                  rows={3}
                  placeholder="Type the full objective question stem clearly..."
                  value={qStem}
                  onChange={(e) => setQStem(e.target.value)}
                  required
                />
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.65rem" }}>
                <div>
                  <label className="form-label" style={{ fontSize: "0.78rem" }}>Option A *</label>
                  <input type="text" className="form-input" value={qOptA} onChange={(e) => setQOptA(e.target.value)} required />
                </div>
                <div>
                  <label className="form-label" style={{ fontSize: "0.78rem" }}>Option B *</label>
                  <input type="text" className="form-input" value={qOptB} onChange={(e) => setQOptB(e.target.value)} required />
                </div>
                <div>
                  <label className="form-label" style={{ fontSize: "0.78rem" }}>Option C *</label>
                  <input type="text" className="form-input" value={qOptC} onChange={(e) => setQOptC(e.target.value)} required />
                </div>
                <div>
                  <label className="form-label" style={{ fontSize: "0.78rem" }}>Option D *</label>
                  <input type="text" className="form-input" value={qOptD} onChange={(e) => setQOptD(e.target.value)} required />
                </div>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "140px 1fr", gap: "0.75rem" }}>
                <div>
                  <label className="form-label" style={{ fontSize: "0.8rem" }}>Correct Key *</label>
                  <select className="form-input" value={qCorrectKey} onChange={(e) => setQCorrectKey(e.target.value as any)}>
                    <option value="A">Option A</option>
                    <option value="B">Option B</option>
                    <option value="C">Option C</option>
                    <option value="D">Option D</option>
                  </select>
                </div>
                <div>
                  <label className="form-label" style={{ fontSize: "0.8rem" }}>Step-by-Step Solution / Explanation</label>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="Shown to students during post-exam review..."
                    value={qExplanation}
                    onChange={(e) => setQExplanation(e.target.value)}
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={savingQuestion}
                className="btn btn-primary"
                style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "0.5rem" }}
              >
                <FiPlus /> {savingQuestion ? "Publishing Question..." : "Publish Question to School CBT Bank"}
              </button>
            </form>

            {/* Recent Custom Questions List */}
            <div style={{ marginTop: "1.5rem", borderTop: "1px solid var(--border-primary)", paddingTop: "1rem" }}>
              <h4 style={{ margin: "0 0 0.75rem 0", fontSize: "0.9rem", color: "var(--text-heading)" }}>
                Published Internal CBT Questions ({customQuestions.length})
              </h4>
              {customQuestions.length === 0 ? (
                <p style={{ margin: 0, fontSize: "0.82rem", color: "var(--text-muted)" }}>
                  No custom questions authored yet. Create your first class quiz question above!
                </p>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: "0.65rem", maxHeight: "280px", overflowY: "auto" }}>
                  {customQuestions.map((q: any) => (
                    <div
                      key={q.id}
                      style={{
                        padding: "0.75rem",
                        borderRadius: "8px",
                        background: "var(--bg-secondary)",
                        border: "1px solid var(--border-primary)",
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "flex-start",
                        gap: "0.5rem",
                      }}
                    >
                      <div>
                        <div style={{ fontSize: "0.72rem", fontWeight: 800, color: "var(--status-success-text)", textTransform: "uppercase" }}>
                          {q.subjectCode} · {q.examBody} {q.topic ? `· ${q.topic}` : ""} (Ans: {q.correctKey})
                        </div>
                        <div style={{ fontSize: "0.84rem", color: "var(--text-heading)", fontWeight: 600, marginTop: "0.2rem" }}>
                          {q.stem}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDeleteCustomQuestion(q.id)}
                        style={{
                          background: "var(--status-error-bg)",
                          color: "var(--status-error-text)",
                          border: "1px solid var(--status-error-border)",
                          borderRadius: "6px",
                          padding: "0.35rem 0.5rem",
                          cursor: "pointer",
                        }}
                        title="Deactivate Question"
                      >
                        <FiTrash2 size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Class Teacher Remarks & Affective / Psychomotor Domain Modal */}
      {selectedStudentForRemark && (
        <div className="portal-modal-overlay">
          <div className="portal-modal-card" style={{ padding: "clamp(1rem, 3vw, 2rem)", maxWidth: "620px" }}>
            <h3 style={{ color: "var(--color-navy-blue)", marginBottom: "0.25rem" }}>
              Class Teacher Remarks &amp; Conduct Ratings
            </h3>
            <p style={{ color: "var(--color-gray-600)", fontSize: "0.9rem", marginBottom: "1.5rem" }}>
              Evaluating <strong>{selectedStudentForRemark.PreferredName || selectedStudentForRemark.AdmissionNo}</strong> ({selectedStudentForRemark.AdmissionNo})
            </p>

            <form onSubmit={handleSaveFormMasterRemark}>
              <div className="form-group">
                <label className="form-label">Class Teacher Remark</label>
                <textarea
                  className="form-input"
                  rows={3}
                  value={formMasterRemarkText}
                  onChange={(e) => setFormMasterRemarkText(e.target.value)}
                  placeholder="e.g. An exceptionally bright and well-behaved student. Keep up the enthusiasm."
                  required
                />
              </div>

              <div className="form-group">
                <label className="form-label">Principal Recommendation / Remark</label>
                <input
                  type="text"
                  className="form-input"
                  value={principalRemarkText}
                  onChange={(e) => setPrincipalRemarkText(e.target.value)}
                  placeholder="e.g. Excellent academic performance. Promoted to next class."
                />
              </div>

              {/* Affective Domain Ratings */}
              <div style={{ marginTop: "1.25rem", marginBottom: "1.25rem" }}>
                <h4 style={{ color: "var(--color-navy-blue)", marginBottom: "0.65rem", fontSize: "0.92rem" }}>
                  1. Behavioral &amp; Affective Domain (Rate 1 to 5)
                </h4>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 210px), 1fr))", gap: "0.65rem" }}>
                  {Object.entries(affectiveTraits).map(([trait, rating]) => (
                    <div key={trait} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", background: "var(--bg-secondary)", padding: "0.5rem 0.75rem", borderRadius: "var(--radius-sm)", border: "1px solid var(--border-primary)" }}>
                      <span style={{ fontSize: "0.84rem", textTransform: "capitalize", fontWeight: 600 }}>{trait}:</span>
                      <select
                        value={rating}
                        onChange={(e) => setAffectiveTraits(prev => ({ ...prev, [trait]: parseInt(e.target.value) }))}
                        style={{ padding: "0.2rem 0.4rem", borderRadius: "4px", border: "1px solid var(--input-outline)", fontWeight: 600 }}
                      >
                        <option value={5}>5 - Excellent</option>
                        <option value={4}>4 - Good</option>
                        <option value={3}>3 - Fair</option>
                        <option value={2}>2 - Poor</option>
                        <option value={1}>1 - Very Poor</option>
                      </select>
                    </div>
                  ))}
                </div>
              </div>

              {/* Psychomotor Domain Ratings */}
              <div style={{ marginTop: "1.25rem", marginBottom: "1.5rem" }}>
                <h4 style={{ color: "var(--text-heading)", marginBottom: "0.65rem", fontSize: "0.92rem" }}>
                  2. Psychomotor &amp; Practical Skills Domain (Rate 1 to 5)
                </h4>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 210px), 1fr))", gap: "0.65rem" }}>
                  {Object.entries(psychomotorTraits).map(([trait, rating]) => (
                    <div key={trait} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", background: "var(--status-success-bg)", padding: "0.5rem 0.75rem", borderRadius: "var(--radius-sm)", border: "1px solid var(--status-success-border)" }}>
                      <span style={{ fontSize: "0.84rem", textTransform: "capitalize", fontWeight: 600, color: "var(--text-primary)" }}>{trait}:</span>
                      <select
                        value={rating}
                        onChange={(e) => setPsychomotorTraits(prev => ({ ...prev, [trait]: parseInt(e.target.value) }))}
                        style={{ padding: "0.2rem 0.4rem", borderRadius: "4px", border: "1px solid var(--status-success-border)", fontWeight: 600 }}
                      >
                        <option value={5}>5 - Excellent</option>
                        <option value={4}>4 - Good</option>
                        <option value={3}>3 - Fair</option>
                        <option value={2}>2 - Poor</option>
                        <option value={1}>1 - Very Poor</option>
                      </select>
                    </div>
                  ))}
                </div>
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end", gap: "1rem", marginTop: "1.5rem" }}>
                <button type="button" className="btn btn-outline" onClick={() => setSelectedStudentForRemark(null)}>Cancel</button>
                <button type="submit" className="btn btn-primary" disabled={loading}>
                  {loading ? "Saving..." : "Save Assessment & Traits"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CBT Score -> CA Gradebook Sync Modal (Option C) */}
      {showCbtSyncModal && (
        <div
          className="portal-modal-overlay"
          style={{ zIndex: 1150 }}
          onClick={() => setShowCbtSyncModal(false)}
        >
          <div
            className="portal-modal-card"
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: "680px", padding: "1.75rem", maxHeight: "90vh", overflowY: "auto" }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "1rem", borderBottom: "1px solid var(--border-subtle)", paddingBottom: "0.75rem" }}>
              <div>
                <h3 style={{ margin: 0, color: "var(--text-heading)" }}>
                  Import CBT Quiz Scores into CA Sheet
                </h3>
                <p style={{ margin: "0.2rem 0 0", fontSize: "0.84rem", color: "var(--text-secondary)" }}>
                  {selectedAllocation?.Subject?.SubjectName} &middot; {selectedAllocation?.Class?.ClassName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCbtSyncModal(false)}
                className="btn btn-outline"
                style={{ padding: "0.3rem 0.65rem", minHeight: "34px" }}
              >
                Close
              </button>
            </div>

            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "0.75rem", background: "var(--bg-secondary)", padding: "0.85rem 1rem", borderRadius: "var(--radius-sm)", marginBottom: "1rem", border: "1px solid var(--border-subtle)" }}>
              <label style={{ fontSize: "0.85rem", fontWeight: 700, color: "var(--text-label)", display: "flex", alignItems: "center", gap: "0.5rem" }}>
                Scale Best CBT % to CA Max Weight:
                <select
                  className="form-input"
                  style={{ width: "auto", padding: "0.35rem 0.6rem" }}
                  value={cbtSyncWeight}
                  onChange={(e) => {
                    const nextW = parseInt(e.target.value, 10);
                    setCbtSyncWeight(nextW);
                    handleOpenCbtSyncModal(nextW);
                  }}
                >
                  <option value={10}>10 Marks (Quiz Component)</option>
                  <option value={20}>20 Marks (Half CA Weight)</option>
                  <option value={30}>30 Marks (3/4 CA Weight)</option>
                  <option value={40}>40 Marks (Full CA Weight)</option>
                </select>
              </label>

              {cbtSyncPreview && (
                <span style={{ fontSize: "0.82rem", fontWeight: 700, color: "var(--status-info-text)" }}>
                  {cbtSyncPreview.matchedCount} of {cbtSyncPreview.totalStudents} student(s) have CBT attempts
                </span>
              )}
            </div>

            {loadingCbtSync ? (
              <div style={{ padding: "2rem", textAlign: "center", color: "var(--text-muted)" }}>
                Fetching completed CBT attempts for this class...
              </div>
            ) : !cbtSyncPreview ? null : (
              <>
                <div style={{ overflowX: "auto", maxHeight: "340px", marginBottom: "1rem" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.84rem" }}>
                    <thead>
                      <tr style={{ background: "var(--bg-secondary)", borderBottom: "1px solid var(--border-primary)" }}>
                        <th style={{ padding: "0.55rem", textAlign: "left" }}>Student</th>
                        <th style={{ padding: "0.55rem", textAlign: "center" }}>Attempts</th>
                        <th style={{ padding: "0.55rem", textAlign: "center" }}>Best CBT %</th>
                        <th style={{ padding: "0.55rem", textAlign: "center" }}>Current CA</th>
                        <th style={{ padding: "0.55rem", textAlign: "center" }}>Scaled CA (/{cbtSyncPreview.maxCaWeight})</th>
                      </tr>
                    </thead>
                    <tbody>
                      {cbtSyncPreview.items.map((item: any) => (
                        <tr key={item.studentId} style={{ borderBottom: "1px solid var(--border-subtle)" }}>
                          <td style={{ padding: "0.55rem" }}>
                            <div style={{ fontWeight: 700, color: "var(--text-heading)" }}>{item.studentName}</div>
                            <div style={{ fontSize: "0.75rem", fontFamily: "monospace", color: "var(--text-muted)" }}>{item.admissionNo}</div>
                          </td>
                          <td style={{ padding: "0.55rem", textAlign: "center" }}>
                            {item.hasAttempt ? `${item.attemptCount} (${item.attemptMode})` : "—"}
                          </td>
                          <td style={{ padding: "0.55rem", textAlign: "center", fontWeight: 700 }}>
                            {item.bestPercent !== null ? `${item.bestPercent}%` : "No attempt"}
                          </td>
                          <td style={{ padding: "0.55rem", textAlign: "center", color: "var(--text-muted)" }}>
                            {item.currentCaScore !== null ? item.currentCaScore : "—"}
                          </td>
                          <td style={{ padding: "0.55rem", textAlign: "center", fontWeight: 800, color: item.hasAttempt ? "var(--status-success-text)" : "var(--text-muted)" }}>
                            {item.scaledCa !== null ? item.scaledCa : "Unchanged"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.65rem" }}>
                  <button
                    type="button"
                    onClick={() => setShowCbtSyncModal(false)}
                    className="btn btn-outline"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={cbtSyncPreview.matchedCount === 0}
                    onClick={handleApplyCbtScoresToCaGrid}
                    className="btn btn-primary"
                  >
                    Apply {cbtSyncPreview.matchedCount} CBT Score(s) to CA Draft Grid
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Official Scheduled CBT Exam -> Terminal Gradebook Sync Modal */}
      {showOfficialExamSyncModal && (
        <div className="portal-modal-overlay" onClick={() => setShowOfficialExamSyncModal(false)}>
          <div
            className="portal-modal-card"
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: "780px", width: "95%", padding: "1.75rem", maxHeight: "90vh", overflowY: "auto" }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "1rem", borderBottom: "1px solid var(--border-subtle)", paddingBottom: "0.75rem" }}>
              <div>
                <h3 style={{ margin: 0, color: "var(--text-heading)" }}>
                  Import Official CBT Exam &rarr; Terminal Gradebook
                </h3>
                <p style={{ margin: "0.2rem 0 0", fontSize: "0.84rem", color: "var(--text-secondary)" }}>
                  {selectedAllocation?.Subject?.SubjectName} &middot; {selectedAllocation?.Class?.ClassName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowOfficialExamSyncModal(false)}
                className="btn btn-outline"
                style={{ padding: "0.3rem 0.65rem", minHeight: "34px" }}
              >
                Close
              </button>
            </div>

            {officialExamList.length === 0 && !loadingOfficialExamSync ? (
              <div style={{ padding: "2rem", textAlign: "center", color: "var(--text-muted)" }}>
                No official scheduled CBT exams found for this class, subject, and active term yet. Create or run one in the <strong>Exam Studio</strong> tab.
              </div>
            ) : (
              <>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem", alignItems: "center", background: "var(--bg-secondary)", padding: "0.85rem 1rem", borderRadius: "var(--radius-sm)", marginBottom: "1rem", border: "1px solid var(--border-subtle)" }}>
                  <label style={{ fontSize: "0.82rem", fontWeight: 700, color: "var(--text-label)", display: "flex", flexDirection: "column", gap: "0.25rem", flex: "1 1 220px" }}>
                    Scheduled Examination
                    <select
                      className="form-input"
                      value={selectedOfficialExamId}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        const picked = officialExamList.find((x: any) => x.id === nextId);
                        const col: "ca" | "exam" = picked?.examType === "TERMINAL_EXAM" ? "exam" : "ca";
                        const w = col === "exam" ? 60 : 20;
                        setSelectedOfficialExamId(nextId);
                        setOfficialSyncColumn(col);
                        setOfficialSyncWeight(w);
                        loadOfficialExamPreview(nextId, col, w);
                      }}
                    >
                      {officialExamList.map((ex: any) => (
                        <option key={ex.id} value={ex.id}>
                          {ex.title} ({ex.examType} · {ex.gradableStudentCount} completed)
                        </option>
                      ))}
                    </select>
                  </label>

                  <label style={{ fontSize: "0.82rem", fontWeight: 700, color: "var(--text-label)", display: "flex", flexDirection: "column", gap: "0.25rem" }}>
                    Target Gradebook Column &amp; Weight
                    <select
                      className="form-input"
                      value={`${officialSyncColumn}:${officialSyncWeight}`}
                      onChange={(e) => {
                        const [col, wStr] = e.target.value.split(":");
                        const nextCol = col as "ca" | "exam";
                        const nextW = parseInt(wStr, 10);
                        setOfficialSyncColumn(nextCol);
                        setOfficialSyncWeight(nextW);
                        loadOfficialExamPreview(selectedOfficialExamId, nextCol, nextW);
                      }}
                    >
                      <option value="exam:60">Exam Score (Full 60 Marks)</option>
                      <option value="exam:40">Exam Score (40 Obj + Manual Theory)</option>
                      <option value="exam:30">Exam Score (30 Obj + Manual Theory)</option>
                      <option value="ca:40">CA Score (Full 40 Marks)</option>
                      <option value="ca:30">CA Score (30 Marks)</option>
                      <option value="ca:20">CA Score (20 Marks)</option>
                      <option value="ca:10">CA Score (10 Marks)</option>
                    </select>
                  </label>

                  <label style={{ fontSize: "0.82rem", fontWeight: 700, color: "var(--text-label)", display: "flex", flexDirection: "column", gap: "0.25rem" }}>
                    Existing Score Handling
                    <select
                      className="form-input"
                      value={officialOverwriteMode}
                      onChange={(e) =>
                        setOfficialOverwriteMode(
                          e.target.value as "OVERWRITE_MATCHED" | "FILL_BLANKS_ONLY"
                        )
                      }
                    >
                      <option value="OVERWRITE_MATCHED">Overwrite matched students</option>
                      <option value="FILL_BLANKS_ONLY">Only fill blank / zero scores</option>
                    </select>
                  </label>
                </div>

                {loadingOfficialExamSync ? (
                  <div style={{ padding: "2rem", textAlign: "center", color: "var(--text-muted)" }}>
                    Loading graded CBT exam attempts...
                  </div>
                ) : !officialExamPreview ? null : (
                  <>
                    {officialExamPreview.lastSyncedAt && (
                      <div style={{ fontSize: "0.78rem", color: "var(--status-success-text)", marginBottom: "0.6rem", fontWeight: 600 }}>
                        Previously synced to gradebook on {new Date(officialExamPreview.lastSyncedAt).toLocaleString()} ({officialExamPreview.lastSyncedBy || "Staff"})
                      </div>
                    )}

                    <div style={{ overflowX: "auto", maxHeight: "320px", marginBottom: "1rem" }}>
                      {officialExamPreview.examMode === "HYBRID" && officialSyncColumn === "exam" && (
                        <div
                          style={{
                            background: "var(--status-info-bg)",
                            color: "var(--status-info-text)",
                            border: "1px solid var(--status-info-border)",
                            borderRadius: "var(--radius-sm)",
                            padding: "0.55rem 0.8rem",
                            fontSize: "0.78rem",
                            fontWeight: 700,
                            marginBottom: "0.65rem",
                          }}
                        >
                          Hybrid Component Sync Active (CBT Objective /{officialExamPreview.examCbtMaxMarks} + Paper 2 Theory /{officialExamPreview.examTheoryMaxMarks}). Saved Theory marks are strictly preserved.
                        </div>
                      )}
                      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.84rem" }}>
                        <thead>
                          <tr style={{ background: "var(--bg-secondary)", borderBottom: "1px solid var(--border-primary)" }}>
                            <th style={{ padding: "0.55rem", textAlign: "left" }}>Student</th>
                            <th style={{ padding: "0.55rem", textAlign: "center" }}>
                              CBT Score (/{officialExamPreview.maxWeight})
                            </th>
                            {officialExamPreview.examMode === "HYBRID" && officialSyncColumn === "exam" ? (
                              <>
                                <th style={{ padding: "0.55rem", textAlign: "center" }}>
                                  Saved Theory (/{officialExamPreview.examTheoryMaxMarks})
                                </th>
                                <th style={{ padding: "0.55rem", textAlign: "center" }}>
                                  Resulting Total (/60)
                                </th>
                                <th style={{ padding: "0.55rem", textAlign: "center" }}>Status</th>
                              </>
                            ) : (
                              <>
                                <th style={{ padding: "0.55rem", textAlign: "center" }}>Current CA / Exam</th>
                                <th style={{ padding: "0.55rem", textAlign: "center" }}>
                                  Scaled {officialSyncColumn.toUpperCase()} (/{officialExamPreview.maxWeight})
                                </th>
                              </>
                            )}
                          </tr>
                        </thead>
                        <tbody>
                          {(officialExamPreview.items || []).map((item: any) => (
                            <tr key={item.studentId} style={{ borderBottom: "1px solid var(--border-subtle)" }}>
                              <td style={{ padding: "0.55rem" }}>
                                <div style={{ fontWeight: 700, color: "var(--text-heading)" }}>{item.studentName}</div>
                                <div style={{ fontSize: "0.75rem", fontFamily: "monospace", color: "var(--text-muted)" }}>{item.admissionNo}</div>
                              </td>
                              <td style={{ padding: "0.55rem", textAlign: "center", fontWeight: 700 }}>
                                {item.hasAttempt
                                  ? `${item.scaledScore}/${officialExamPreview.maxWeight} (${item.scorePercent}%)`
                                  : item.attemptStatus === "TERMINATED"
                                  ? "Terminated"
                                  : item.attemptStatus === "ACTIVE"
                                  ? "In progress"
                                  : "No attempt"}
                              </td>
                              {officialExamPreview.examMode === "HYBRID" && officialSyncColumn === "exam" ? (
                                <>
                                  <td style={{ padding: "0.55rem", textAlign: "center", color: "var(--text-secondary)" }}>
                                    {item.currentTheoryScore !== null && item.currentTheoryScore !== undefined
                                      ? `${item.currentTheoryScore}/${officialExamPreview.examTheoryMaxMarks}`
                                      : "Not entered"}
                                  </td>
                                  <td style={{ padding: "0.55rem", textAlign: "center", fontWeight: 800, color: item.projectedExamTotal !== null ? "var(--status-success-text)" : "var(--text-muted)" }}>
                                    {item.projectedExamTotal !== null ? `${item.projectedExamTotal}/60` : "Pending"}
                                  </td>
                                  <td style={{ padding: "0.55rem", textAlign: "center", fontSize: "0.76rem", fontWeight: 700 }}>
                                    <span
                                      style={{
                                        padding: "0.15rem 0.5rem",
                                        borderRadius: "999px",
                                        background:
                                          item.previewStatus === "Safe"
                                            ? "var(--status-success-bg)"
                                            : item.previewStatus === "Blocked"
                                            ? "var(--status-error-bg)"
                                            : item.previewStatus === "Pending"
                                            ? "var(--status-warning-bg)"
                                            : "var(--bg-secondary)",
                                        color:
                                          item.previewStatus === "Safe"
                                            ? "var(--status-success-text)"
                                            : item.previewStatus === "Blocked"
                                            ? "var(--status-error-text)"
                                            : item.previewStatus === "Pending"
                                            ? "var(--status-warning-text)"
                                            : "var(--text-muted)",
                                      }}
                                    >
                                      {item.previewStatus || "Unchanged"}
                                    </span>
                                  </td>
                                </>
                              ) : (
                                <>
                                  <td style={{ padding: "0.55rem", textAlign: "center", color: "var(--text-muted)" }}>
                                    {item.currentCaScore ?? "—"} / {item.currentExamScore ?? "—"}
                                  </td>
                                  <td style={{ padding: "0.55rem", textAlign: "center", fontWeight: 800, color: item.hasAttempt ? "var(--status-success-text)" : "var(--text-muted)" }}>
                                    {item.scaledScore !== null ? item.scaledScore : "Unchanged"}
                                  </td>
                                </>
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.65rem", flexWrap: "wrap" }}>
                      <button
                        type="button"
                        onClick={() => setShowOfficialExamSyncModal(false)}
                        className="btn btn-outline"
                      >
                        Cancel
                      </button>
                      {!(officialExamPreview.examMode === "HYBRID" && officialSyncColumn === "exam") && (
                        <button
                          type="button"
                          disabled={officialExamPreview.matchedCount === 0}
                          onClick={handleApplyOfficialExamToGrid}
                          className="btn btn-outline"
                        >
                          Populate Draft Grid ({officialExamPreview.matchedCount})
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={
                          committingOfficialExamSync ||
                          officialExamPreview.matchedCount === 0 ||
                          officialExamPreview.isSheetLocked
                        }
                        onClick={handleCommitOfficialExamToGradebook}
                        className="btn btn-primary"
                      >
                        {committingOfficialExamSync
                          ? "Saving to Gradebook..."
                          : officialExamPreview.examMode === "HYBRID" && officialSyncColumn === "exam"
                          ? `Sync CBT Component (${officialExamPreview.matchedCount}) — Preserve Theory`
                          : `Save Directly to Gradebook (${officialExamPreview.matchedCount})`}
                      </button>
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* Configure Subject Examination Mode Modal (Admin / Principal / Exam Officer) */}
      {showExamModeModal && (
        <div className="portal-modal-overlay" onClick={() => setShowExamModeModal(false)}>
          <div
            className="portal-modal-card"
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: "520px", width: "95%", padding: "1.5rem" }}
          >
            <h3 style={{ margin: "0 0 0.35rem 0", color: "var(--text-heading)" }}>
              Configure Subject Examination Mode
            </h3>
            <p style={{ margin: "0 0 1rem 0", fontSize: "0.84rem", color: "var(--text-secondary)" }}>
              {selectedAllocation?.Subject?.SubjectName} &middot; {selectedAllocation?.Class?.ClassName}
            </p>

            <div style={{ display: "flex", flexDirection: "column", gap: "0.85rem", marginBottom: "1rem" }}>
              <label style={{ fontSize: "0.84rem", fontWeight: 700 }}>
                Official Examination Mode
                <select
                  className="form-input"
                  style={{ marginTop: "0.3rem" }}
                  value={modeDraftType}
                  onChange={(e) => {
                    setModeDraftType(e.target.value as ExamModeValue);
                    setModeImpactWarning(null);
                  }}
                >
                  <option value="COMBINED">Combined Examination (/60)</option>
                  <option value="HYBRID">Hybrid Examination (CBT Objective + Paper 2 Theory = /60)</option>
                </select>
              </label>

              {modeDraftType === "HYBRID" && (
                <label style={{ fontSize: "0.84rem", fontWeight: 700 }}>
                  Hybrid Component Allocation (Must Sum to 60)
                  <select
                    className="form-input"
                    style={{ marginTop: "0.3rem" }}
                    value={modeDraftCbtMax}
                    onChange={(e) => {
                      setModeDraftCbtMax(parseInt(e.target.value, 10));
                      setModeImpactWarning(null);
                    }}
                  >
                    <option value={40}>CBT Objective 40 + Paper 2 Theory 20 = 60</option>
                    <option value={30}>CBT Objective 30 + Paper 2 Theory 30 = 60</option>
                    <option value={35}>CBT Objective 35 + Paper 2 Theory 25 = 60</option>
                    <option value={20}>CBT Objective 20 + Paper 2 Theory 40 = 60</option>
                  </select>
                </label>
              )}

              {modeImpactWarning && (
                <div
                  style={{
                    background: "var(--status-warning-bg)",
                    color: "var(--status-warning-text)",
                    border: "1px solid var(--status-warning-border)",
                    borderRadius: "var(--radius-sm)",
                    padding: "0.75rem",
                    fontSize: "0.8rem",
                    fontWeight: 600,
                  }}
                >
                  Impact Preview: {modeImpactWarning.existingWithExamCount} student(s) already have recorded exam scores under <strong>{modeImpactWarning.currentMode}</strong> mode. Existing records will NOT be erased, but future saves will follow <strong>{modeImpactWarning.requestedMode}</strong> rules. Click Confirm to proceed.
                </div>
              )}
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.6rem" }}>
              <button
                type="button"
                onClick={() => {
                  setShowExamModeModal(false);
                  setModeImpactWarning(null);
                }}
                className="btn btn-outline"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingExamMode}
                onClick={() => handleSaveExamModeConfig(Boolean(modeImpactWarning))}
                className="btn btn-primary"
              >
                {savingExamMode
                  ? "Saving..."
                  : modeImpactWarning
                  ? "Confirm Mode Change"
                  : "Save Examination Mode"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Audited Principal / Admin CBT Objective Override Modal */}
      {overrideTargetStudent && (
        <div className="portal-modal-overlay" onClick={() => setOverrideTargetStudent(null)}>
          <div
            className="portal-modal-card"
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: "480px", width: "95%", padding: "1.5rem" }}
          >
            <h3 style={{ margin: "0 0 0.3rem 0", color: "var(--text-heading)" }}>
              Audited CBT Objective Override
            </h3>
            <p style={{ margin: "0 0 1rem 0", fontSize: "0.84rem", color: "var(--text-secondary)" }}>
              {overrideTargetStudent.PreferredName || overrideTargetStudent.User?.Email} ({overrideTargetStudent.AdmissionNo}) &middot; Preserves saved Paper 2 Theory marks
            </p>

            <div style={{ display: "flex", flexDirection: "column", gap: "0.8rem", marginBottom: "1rem" }}>
              <label style={{ fontSize: "0.84rem", fontWeight: 700 }}>
                CBT Objective Score (Max {examConfig.examCbtMaxTenths / 10})
                <input
                  type="number"
                  min={0}
                  max={examConfig.examCbtMaxTenths / 10}
                  step={0.5}
                  className="form-input"
                  style={{ marginTop: "0.25rem" }}
                  value={overrideCbtScoreInput}
                  onChange={(e) => setOverrideCbtScoreInput(e.target.value)}
                />
              </label>
              <label style={{ fontSize: "0.84rem", fontWeight: 700 }}>
                Mandatory Audit Reason
                <textarea
                  rows={3}
                  className="form-input"
                  style={{ marginTop: "0.25rem" }}
                  placeholder="State official verification reason (min 5 characters)..."
                  value={overrideReasonInput}
                  onChange={(e) => setOverrideReasonInput(e.target.value)}
                />
              </label>
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.6rem" }}>
              <button type="button" onClick={() => setOverrideTargetStudent(null)} className="btn btn-outline">
                Cancel
              </button>
              <button
                type="button"
                disabled={savingCbtOverride}
                onClick={handleSaveCbtObjectiveOverride}
                className="btn btn-primary"
              >
                {savingCbtOverride ? "Saving Override..." : "Save Audited Override"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Class Teacher Class List PDF Sync Modal */}
      <ClassListSyncModal
        isOpen={showSyncModal}
        onClose={() => setShowSyncModal(false)}
        initialClassId={syncClassId}
        classes={dashboardData?.formMasterClasses || []}
        onSuccess={() => loadData()}
      />
    </div>
  );
}
