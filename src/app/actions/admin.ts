"use server";

import prisma from "@/lib/db";
import crypto from "crypto";
import { revalidatePath } from "next/cache";
import bcrypt from "bcryptjs";
import {
  requireActiveUser,
  requireRole,
  requireCapability,
  writeAuditLog,
  sanitizeCsvCell,
  ALL_CAPABILITIES,
  CAPABILITY_PRESETS,
  resolveActorCapabilities,
  isFullCapabilitySet,
  type Capability,
  type CapabilityPresetName,
} from "@/lib/authz";
import {
  generateTotpSecret,
  verifyTotpCode,
  buildOtpAuthUri,
  generateRecoveryCodes,
} from "@/server/security/totp";
import { sendAdmissionDecisionNotification, sendTeacherOnboardingEmail } from "@/lib/email";
import {
  encryptTotpSecret,
  decryptTotpSecret,
  claimTotpCodeSingleUse,
  grantStepUpSession,
  requireStepUpIfTotpEnabled,
  timingSafeCompare,
  rateLimit,
} from "@/lib/security";
import {
  generateNextWofsStudentId,
  generateStudentInvitationSecrets,
} from "@/lib/student-id";

// Ensure the user holds an authorized administrative role in Layer 3
async function requireAdmin() {
  return requireRole(["SUPER_ADMIN", "PRINCIPAL", "BURSAR", "ADMISSIONS", "Admin"]);
}

export async function getAdminDashboardStats() {
  try {
    const actor = await requireAdmin();

    const [
      totalStudentsRes,
      totalTeachersRes,
      activeTermRes,
      primaryCountRes,
      secondaryCountRes,
      pendingAdmissionsRes,
      pendingPaymentsRes,
      recentAuditLogsRes,
      contactLogsRes,
    ] = await Promise.allSettled([
      prisma.student.count(),
      prisma.user.count({
        where: {
          Role: {
            RoleName: { in: ["Teacher", "TEACHER", "FORM_MASTER"] },
          },
        },
      }),
      prisma.academic_Term.findFirst({
        where: { IsActive: true },
      }),
      prisma.student.count({ where: { Class: { Level: "Primary" } } }),
      prisma.student.count({ where: { Class: { Level: "Secondary" } } }),
      prisma.admission_Application.count({
        where: { status: "Pending" },
      }),
      prisma.payment_Record.count({
        where: { Status: "Pending" },
      }),
      prisma.auditLog.findMany({
        take: 8,
        orderBy: { CreatedAt: "desc" },
      }),
      prisma.auditLog.findMany({
        where: {
          Entity: "ContactMessage",
          Action: {
            in: ["PUBLIC_CONTACT_INQUIRY", "CONTACT_INQUIRY_STATUS", "CONTACT_INQUIRY_REPLY"],
          },
        },
        select: { Action: true, EntityID: true },
        orderBy: { CreatedAt: "desc" },
        take: 2500,
      }),
    ]);

    const totalStudents = totalStudentsRes.status === "fulfilled" ? totalStudentsRes.value : 0;
    const totalTeachers = totalTeachersRes.status === "fulfilled" ? totalTeachersRes.value : 0;
    const activeTerm = activeTermRes.status === "fulfilled" ? activeTermRes.value : null;
    const primaryCount = primaryCountRes.status === "fulfilled" ? primaryCountRes.value : 0;
    const secondaryCount = secondaryCountRes.status === "fulfilled" ? secondaryCountRes.value : 0;
    const pendingAdmissions = pendingAdmissionsRes.status === "fulfilled" ? pendingAdmissionsRes.value : 0;
    const pendingPayments = pendingPaymentsRes.status === "fulfilled" ? pendingPaymentsRes.value : 0;
    const rawAuditLogs = recentAuditLogsRes.status === "fulfilled" ? recentAuditLogsRes.value : [];
    const contactLogs = (contactLogsRes.status === "fulfilled" ? contactLogsRes.value : []).slice().reverse();
    const openInquiryRefs = new Set<string>();
    for (const entry of contactLogs) {
      if (entry.Action === "PUBLIC_CONTACT_INQUIRY") {
        openInquiryRefs.add(String(entry.EntityID));
      } else {
        openInquiryRefs.delete(String(entry.EntityID));
      }
    }
    const openInquiries = openInquiryRefs.size;

    // Ensure AuditLog objects are plain JSON-serializable objects for Next.js Server Actions
    const recentAuditLogs = rawAuditLogs.map((log: any) => ({
      id: String(log.id),
      ActorID: log.ActorID ?? null,
      Action: String(log.Action || ""),
      Entity: String(log.Entity || ""),
      EntityID: String(log.EntityID || ""),
      OldValue: log.OldValue ?? null,
      NewValue: log.NewValue ?? null,
      CreatedAt: log.CreatedAt ? new Date(log.CreatedAt).toISOString() : new Date().toISOString(),
    }));

    let totalRevenue = 0;
    let paymentCount = 0;

    if (activeTerm) {
      try {
        const payments = await prisma.payment_Record.aggregate({
          where: {
            TermID: activeTerm.TermID,
            Status: { in: ["Approved", "Successful", "APPROVED", "SUCCESSFUL"] },
          },
          _sum: { AmountPaid: true },
          _count: { PaymentID: true },
        });
        totalRevenue = Number(payments._sum.AmountPaid || 0);
        paymentCount = Number(payments._count.PaymentID || 0);
      } catch (e) {
        console.warn("Payment aggregate warning:", e);
      }
    }

    const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const now = new Date();
    const monthlyBuckets: Array<{ key: string; name: string; revenue: number }> = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      monthlyBuckets.push({
        key,
        name: `${MONTH_LABELS[d.getMonth()]} ${String(d.getFullYear()).slice(-2)}`,
        revenue: 0,
      });
    }

    try {
      const sixMonthsStart = new Date(now.getFullYear(), now.getMonth() - 5, 1);
      const recentApprovedPayments = await prisma.payment_Record.findMany({
        where: {
          Status: { in: ["Approved", "Successful", "APPROVED", "SUCCESSFUL"] },
          PaymentDate: { gte: sixMonthsStart },
        },
        select: {
          AmountPaid: true,
          PaymentDate: true,
        },
      });

      const bucketByKey = new Map(monthlyBuckets.map((b) => [b.key, b]));
      for (const rec of recentApprovedPayments) {
        if (!rec.PaymentDate) continue;
        const dt = new Date(rec.PaymentDate);
        const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}`;
        const bucket = bucketByKey.get(key);
        if (bucket) {
          bucket.revenue += Math.max(0, Number(rec.AmountPaid) || 0);
        }
      }
    } catch (e) {
      console.warn("Monthly revenue trend aggregate warning:", e);
    }

    const monthlyRevenue = monthlyBuckets.map(({ name, revenue }) => ({
      name,
      revenue: Math.round(revenue),
    }));

    const studentDistribution = [
      { name: "Primary", value: primaryCount || 1 },
      { name: "Secondary", value: secondaryCount || 1 },
    ];

    return {
      success: true,
      actorCapabilities: actor.Capabilities,
      stats: {
        totalStudents,
        totalTeachers,
        totalRevenue,
        paymentCount,
        pendingAdmissions,
        pendingPayments,
        openInquiries,
        activeTerm: activeTerm ? `${activeTerm.SessionName} - ${activeTerm.TermName}` : "None",
      },
      recentAuditLogs,
      charts: {
        monthlyRevenue,
        studentDistribution,
      },
    };
  } catch (error: any) {
    console.error("Admin stats error:", error);
    return {
      success: false,
      error: error.message || "Failed to fetch admin stats",
      actorCapabilities: ALL_CAPABILITIES,
      stats: {
        totalStudents: 0,
        totalTeachers: 0,
        totalRevenue: 0,
        paymentCount: 0,
        pendingAdmissions: 0,
        pendingPayments: 0,
        openInquiries: 0,
        activeTerm: "Active Session",
      },
      recentAuditLogs: [],
      charts: {
        monthlyRevenue: [
          { name: "Jan", revenue: 400000 },
          { name: "Feb", revenue: 300000 },
          { name: "Mar", revenue: 500000 },
          { name: "Apr", revenue: 700000 },
          { name: "May", revenue: 200000 },
          { name: "Jun", revenue: 600000 },
        ],
        studentDistribution: [
          { name: "Primary", value: 1 },
          { name: "Secondary", value: 1 },
        ],
      },
    };
  }
}

// ==========================================
// 1. USER PROVISIONING & CAPABILITY PRESETS (Section B.2)
// ==========================================

export async function getUsersList(roleFilter?: string) {
  try {
    await requireCapability("MANAGE_USERS");
    const rawUsers = await prisma.user.findMany({
      where: roleFilter ? { Role: { RoleName: roleFilter } } : undefined,
      include: {
        Role: true,
        RoleAssignments: true,
        Student: {
          include: { Class: true },
        },
        FormMasterClasses: true,
        TeacherMaps: {
          include: { Subject: true, Class: true },
        },
      },
      orderBy: { UserID: "desc" },
    });

    const users = rawUsers.map((u) => {
      const assignedRoles = Array.isArray(u.RoleAssignments)
        ? u.RoleAssignments.map((ra) => ra.Role)
        : [];
      const resolvedCaps = Array.from(
        resolveActorCapabilities(
          u.Capabilities as string[] | undefined,
          assignedRoles,
          u.Role?.RoleName
        )
      );
      const { PasswordHash, TotpSecret, TotpBackupCodes, ...safeUser } = u;
      return {
        ...safeUser,
        resolvedCapabilities: resolvedCaps,
      };
    });

    return { success: true, users };
  } catch (error: any) {
    console.error("getUsersList error:", error);
    return { success: false, error: error.message || "Failed to fetch users" };
  }
}

async function countActiveFullAdmins(): Promise<number> {
  const admins = await prisma.user.findMany({
    where: {
      IsActive: true,
      Role: { RoleName: { in: ["Admin", "SUPER_ADMIN", "PRINCIPAL", "BURSAR", "ADMISSIONS"] } },
    },
    include: {
      Role: true,
      RoleAssignments: true,
    },
  });

  let count = 0;
  for (const a of admins) {
    const assignedRoles = Array.isArray(a.RoleAssignments)
      ? a.RoleAssignments.map((ra) => ra.Role)
      : [];
    const caps = resolveActorCapabilities(
      a.Capabilities as string[] | undefined,
      assignedRoles,
      a.Role?.RoleName
    );
    if (isFullCapabilitySet(caps)) {
      count++;
    }
  }
  return count;
}

/**
 * Section B.2 Capability & Preset Assignment:
 * - Only an ADMIN with MANAGE_USERS can update capabilities.
 * - Guardrail 1: No one can add or modify capabilities on their own account.
 * - Guardrail 2: The last FULL admin cannot be removed, deactivated, or demoted.
 */
export async function updateAdminCapabilities(data: {
  targetUserId: number;
  capabilities?: Capability[];
  preset?: CapabilityPresetName;
  reason?: string;
}) {
  try {
    const actor = await requireCapability("MANAGE_USERS");
    await requireStepUpIfTotpEnabled(actor.UserID, "updateAdminCapabilities");
    const targetUserId = Number(data.targetUserId);

    if (actor.UserID === targetUserId) {
      return {
        success: false,
        error: "Not allowed: Nobody can grant or modify permissions on their own account.",
      };
    }

    const target = await prisma.user.findUnique({
      where: { UserID: targetUserId },
      include: { Role: true, RoleAssignments: true },
    });

    if (!target) {
      return { success: false, error: "Target user account not found." };
    }

    const nextCaps: Capability[] = data.preset
      ? CAPABILITY_PRESETS[data.preset]
      : (data.capabilities || []).filter((c): c is Capability => ALL_CAPABILITIES.includes(c));

    const currentAssignedRoles = Array.isArray(target.RoleAssignments)
      ? target.RoleAssignments.map((ra) => ra.Role)
      : [];
    const currentCaps = resolveActorCapabilities(
      target.Capabilities as string[] | undefined,
      currentAssignedRoles,
      target.Role?.RoleName
    );

    if (isFullCapabilitySet(currentCaps) && !isFullCapabilitySet(nextCaps)) {
      const fullCount = await countActiveFullAdmins();
      if (fullCount <= 1) {
        return {
          success: false,
          error: "Not allowed: The last Full Admin cannot be demoted.",
        };
      }
    }

    const updated = await prisma.user.update({
      where: { UserID: targetUserId },
      data: {
        Capabilities: nextCaps,
        TokenVersion: { increment: 1 },
      },
    });

    await writeAuditLog({
      actorId: actor.UserID,
      action: "ADMIN_CAPABILITIES_UPDATED",
      entity: "User",
      entityId: targetUserId,
      reason: data.reason || (data.preset ? `Preset applied: ${data.preset}` : "Custom capability update"),
      oldValue: { capabilities: Array.from(currentCaps) },
      newValue: { capabilities: nextCaps, preset: data.preset ?? null, tokenVersion: updated.TokenVersion },
    });

    revalidatePath("/portal/admin/users");
    return {
      success: true,
      capabilities: nextCaps,
      message: `Updated capabilities (${nextCaps.length} active) for ${target.Email}.`,
    };
  } catch (error: any) {
    console.error("updateAdminCapabilities error:", error);
    return { success: false, error: error.message || "Failed to update admin capabilities." };
  }
}

export async function createUserAccount(data: {
  email: string;
  roleName: string;
  password?: string;
  name?: string;
}) {
  try {
    const actor = await requireCapability("MANAGE_USERS");
    const emailClean = data.email.trim().toLowerCase();
    const existing = await prisma.user.findUnique({
      where: { Email: emailClean },
    });

    if (existing) {
      return { success: false, error: "A user account with this email already exists." };
    }

    const role = await prisma.role.findUnique({
      where: { RoleName: data.roleName },
    });

    if (!role) {
      return { success: false, error: `Role '${data.roleName}' does not exist.` };
    }

    const requestedUpper = role.RoleName.toUpperCase();
    if (
      (requestedUpper === "SUPER_ADMIN" || requestedUpper === "ADMIN") &&
      !actor.roles.has("SUPER_ADMIN") &&
      !actor.roles.has("Admin")
    ) {
      return {
        success: false,
        error: "Privilege Guardrail: Only a SUPER_ADMIN can provision another full Admin account.",
      };
    }

    const isAutoPassword = !data.password || data.password.trim().length === 0;
    let defaultPassword = (data.password || "").trim();
    if (isAutoPassword) {
      const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
      let randPart = "";
      for (let i = 0; i < 8; i++) {
        randPart += alphabet[crypto.randomInt(0, alphabet.length)];
      }
      defaultPassword = `Wof@${randPart}!`;
    } else if (defaultPassword.length < 8) {
      return {
        success: false,
        error: "Password must be at least 8 characters long.",
      };
    }

    const passwordHash = await bcrypt.hash(defaultPassword, 12);

    const user = await prisma.user.create({
      data: {
        Email: emailClean,
        PasswordHash: passwordHash,
        RoleID: role.RoleID,
        IsActive: true,
        MustChangePassword: isAutoPassword,
      },
      select: {
        UserID: true,
        Email: true,
        RoleID: true,
        IsActive: true,
      },
    });

    await writeAuditLog({
      actorId: actor.UserID,
      actorRoles: Array.from(actor.roles).join(","),
      action: "USER_ACCOUNT_CREATED",
      entity: "User",
      entityId: user.UserID,
      newValue: { email: user.Email, roleName: role.RoleName },
    });

    revalidatePath("/portal/admin/users");
    revalidatePath("/portal/admin/teachers");
    return { success: true, user, defaultPassword };
  } catch (error: any) {
    console.error("createUserAccount error:", error);
    return { success: false, error: error.message || "Failed to create user account" };
  }
}

export async function toggleUserStatus(userId: number, isActive: boolean) {
  try {
    const actor = await requireCapability("MANAGE_USERS");
    await requireStepUpIfTotpEnabled(actor.UserID, "toggleUserStatus");
    if (!isActive && actor.UserID === userId) {
      return {
        success: false,
        error: "Not allowed: You cannot deactivate your own account.",
      };
    }

    if (!isActive) {
      const target = await prisma.user.findUnique({
        where: { UserID: userId },
        include: { Role: true, RoleAssignments: true },
      });
      if (target) {
        const assignedRoles = Array.isArray(target.RoleAssignments)
          ? target.RoleAssignments.map((ra) => ra.Role)
          : [];
        const caps = resolveActorCapabilities(
          target.Capabilities as string[] | undefined,
          assignedRoles,
          target.Role?.RoleName
        );
        if (isFullCapabilitySet(caps)) {
          const fullCount = await countActiveFullAdmins();
          if (fullCount <= 1) {
            return {
              success: false,
              error: "Not allowed: The last Full Admin cannot be deactivated.",
            };
          }
        }
      }
    }

    const updated = await prisma.user.update({
      where: { UserID: userId },
      data: {
        IsActive: isActive,
        TokenVersion: { increment: 1 },
      },
    });

    await writeAuditLog({
      actorUserId: actor.UserID,
      actorRoles: Array.from(actor.roles).join(","),
      action: isActive ? "USER_ACTIVATE" : "USER_DEACTIVATE",
      targetTable: "User",
      targetId: String(userId),
      afterState: { isActive: updated.IsActive, tokenVersion: updated.TokenVersion }
    });

    revalidatePath("/portal/admin/users");
    return { success: true, isActive: updated.IsActive };
  } catch (error: any) {
    console.error("toggleUserStatus error:", error);
    return { success: false, error: error.message || "Failed to toggle user status" };
  }
}

export async function adminResetPassword(userId: number, newPassword?: string) {
  try {
    const actor = await requireRole(["SUPER_ADMIN", "PRINCIPAL", "Admin"]);
    await requireStepUpIfTotpEnabled(actor.UserID, "adminResetPassword");
    const target = await prisma.user.findUnique({
      where: { UserID: userId },
      include: { Role: true, RoleAssignments: true },
    });

    if (!target) {
      return { success: false, error: "Target user account not found." };
    }

    const targetIsSuperAdmin =
      target.Role?.RoleName === "SUPER_ADMIN" ||
      target.Role?.RoleName === "Admin" ||
      target.RoleAssignments.some((ra) => ra.Role === "SUPER_ADMIN");

    if (targetIsSuperAdmin && !actor.roles.has("SUPER_ADMIN") && !actor.roles.has("Admin")) {
      return {
        success: false,
        error: "Privilege Guardrail: Only a SUPER_ADMIN can reset another SUPER_ADMIN password.",
      };
    }

    const isAutoReset = !newPassword || newPassword.trim().length === 0;
    let pass = (newPassword || "").trim();
    if (isAutoReset) {
      const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
      let randPart = "";
      for (let i = 0; i < 8; i++) {
        randPart += alphabet[crypto.randomInt(0, alphabet.length)];
      }
      pass = `Wof@${randPart}!`;
    } else if (pass.length < 8) {
      return { success: false, error: "New password must be at least 8 characters long." };
    }

    const passwordHash = await bcrypt.hash(pass, 12);

    const updated = await prisma.user.update({
      where: { UserID: userId },
      data: {
        PasswordHash: passwordHash,
        TokenVersion: { increment: 1 },
        FailedLoginAttempts: 0,
        LockedUntil: null,
        MustChangePassword: isAutoReset,
      },
    });

    await writeAuditLog({
      actorUserId: actor.UserID,
      actorRoles: Array.from(actor.roles).join(","),
      action: "USER_PASSWORD_RESET",
      targetTable: "User",
      targetId: String(userId),
      afterState: { tokenVersion: updated.TokenVersion }
    });

    revalidatePath("/portal/admin/users");
    return { success: true, password: pass };
  } catch (error: any) {
    console.error("adminResetPassword error:", error);
    return { success: false, error: error.message || "Failed to reset password" };
  }
}

// ==========================================
// 2. CLASS, ARM & TEACHER ALLOCATION
// ==========================================

export async function getClassesWithAllocations() {
  try {
    await requireCapability(["MANAGE_STRUCTURE", "MANAGE_USERS"]);
    const classes = await prisma.class.findMany({
      include: {
        FormMaster: {
          select: { UserID: true, Email: true, IsActive: true, RoleID: true },
        },
        Students: true,
        TeacherMaps: {
          include: {
            Teacher: {
              select: { UserID: true, Email: true, IsActive: true, RoleID: true },
            },
            Subject: true,
            Term: true,
          },
        },
      },
      orderBy: { ClassName: "asc" },
    });

    const teachers = await prisma.user.findMany({
      where: { Role: { RoleName: { in: ["Teacher", "TEACHER", "FORM_MASTER"] } }, IsActive: true },
      select: { UserID: true, Email: true, IsActive: true, RoleID: true },
      orderBy: { Email: "asc" },
    });

    const subjects = await prisma.subject.findMany({
      orderBy: { SubjectName: "asc" }
    });

    const activeTerm = await prisma.academic_Term.findFirst({
      where: { IsActive: true }
    });

    return { success: true, classes, teachers, subjects, activeTerm };
  } catch (error: any) {
    console.error("getClassesWithAllocations error:", error);
    return { success: false, error: error.message || "Failed to fetch classes" };
  }
}

export async function addClassArm(className: string, level: string, formMasterId?: number) {
  await requireCapability("MANAGE_STRUCTURE");

  try {
    const existing = await prisma.class.findUnique({
      where: { ClassName: className.trim() }
    });

    if (existing) {
      return { success: false, error: `Class arm '${className}' already exists.` };
    }

    const created = await prisma.class.create({
      data: {
        ClassName: className.trim(),
        Level: level,
        FormMasterID: formMasterId || null
      }
    });

    revalidatePath("/portal/admin/classes");
    return { success: true, class: created };
  } catch (error: any) {
    console.error("addClassArm error:", error);
    return { success: false, error: error.message || "Failed to add class arm" };
  }
}

export async function assignFormMaster(classId: number, teacherUserId: number | null) {
  const actor = await requireCapability("MANAGE_STRUCTURE");

  try {
    const updated = await prisma.class.update({
      where: { ClassID: classId },
      data: { FormMasterID: teacherUserId },
    });

    if (teacherUserId) {
      await prisma.userRoleAssignment.upsert({
        where: {
          UserID_Role: {
            UserID: teacherUserId,
            Role: "FORM_MASTER",
          },
        },
        update: {},
        create: {
          UserID: teacherUserId,
          Role: "FORM_MASTER",
        },
      });
    }

    await writeAuditLog({
      actorUserId: actor.UserID,
      actorRoles: Array.from(actor.roles).join(","),
      action: "FORM_MASTER_ASSIGNED",
      targetTable: "Class",
      targetId: String(classId),
      afterState: { className: updated.ClassName, formMasterId: teacherUserId },
    });

    revalidatePath("/portal/admin/classes");
    revalidatePath("/portal/admin/teachers");
    return { success: true, class: updated };
  } catch (error: any) {
    console.error("assignFormMaster error:", error);
    return { success: false, error: error.message || "Failed to assign Class Teacher" };
  }
}

export async function assignSubjectTeacher(data: {
  teacherId: number;
  subjectId: number;
  classId: number;
  termId?: number;
}) {
  await requireCapability("MANAGE_STRUCTURE");

  try {
    // If no term specified, default to active term
    let termId = data.termId;
    if (!termId) {
      const active = await prisma.academic_Term.findFirst({ where: { IsActive: true } });
      termId = active?.TermID;
    }

    const mapping = await prisma.teacher_Subject_Map.upsert({
      where: {
        TeacherID_SubjectID_ClassID_TermID: {
          TeacherID: data.teacherId,
          SubjectID: data.subjectId,
          ClassID: data.classId,
          TermID: termId || 1
        }
      },
      update: {},
      create: {
        TeacherID: data.teacherId,
        SubjectID: data.subjectId,
        ClassID: data.classId,
        TermID: termId || null
      }
    });

    revalidatePath("/portal/admin/teachers");
    revalidatePath("/portal/admin/classes");
    return { success: true, mapping };
  } catch (error: any) {
    console.error("assignSubjectTeacher error:", error);
    return { success: false, error: error.message || "Failed to assign subject teacher" };
  }
}

export async function removeSubjectTeacherMap(mapId: number) {
  await requireCapability("MANAGE_STRUCTURE");

  try {
    await prisma.teacher_Subject_Map.delete({
      where: { id: mapId }
    });

    revalidatePath("/portal/admin/teachers");
    revalidatePath("/portal/admin/classes");
    return { success: true };
  } catch (error: any) {
    console.error("removeSubjectTeacherMap error:", error);
    return { success: false, error: error.message || "Failed to remove mapping" };
  }
}

/**
 * Unified One-Step Teacher Enrollment & Academic Allocation Action:
 * Atomically provisions the teacher's User account, assigns their optional Class Teacher Arm,
 * maps their Subject + Class Arm allocations for the active term, writes a hash-chained AuditLog,
 * and dispatches an onboarding welcome email via SMTP.
 */
export async function enrollTeacherComplete(data: {
  email: string;
  password?: string;
  staffTitle?: string;
  formMasterClassId?: number | null;
  allocations?: Array<{ subjectId: number; classId: number }>;
  sendWelcomeEmail?: boolean;
}) {
  try {
    const actor = await requireCapability("MANAGE_USERS");
    await requireStepUpIfTotpEnabled(actor.UserID, "enrollTeacherComplete");

    const emailClean = (data.email || "").trim().toLowerCase();
    if (!emailClean || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailClean)) {
      return { success: false, error: "Please provide a valid staff email address." };
    }

    const existingUser = await prisma.user.findUnique({
      where: { Email: emailClean },
    });
    if (existingUser) {
      return {
        success: false,
        error: `A portal account with email '${emailClean}' already exists. You can assign subjects or Class Teacher duties to them directly on their card below.`,
      };
    }

    // Generate cryptographically secure 12-char password if blank
    let plainPassword = (data.password || "").trim();
    if (!plainPassword) {
      const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
      let randPart = "";
      for (let i = 0; i < 7; i++) {
        randPart += alphabet[crypto.randomInt(0, alphabet.length)];
      }
      plainPassword = `Wof@${randPart}!`;
    } else if (plainPassword.length < 8) {
      return {
        success: false,
        error: "Initial password must be at least 8 characters long.",
      };
    }

    const passwordHash = await bcrypt.hash(plainPassword, 12);

    // Ensure Teacher Role exists
    let teacherRole = await prisma.role.findFirst({
      where: { RoleName: { in: ["Teacher", "TEACHER"] } },
    });
    if (!teacherRole) {
      teacherRole = await prisma.role.create({
        data: { RoleName: "Teacher", Permissions: "teacher" },
      });
    }

    const activeTerm = await prisma.academic_Term.findFirst({
      where: { IsActive: true },
    });
    const activeTermId = activeTerm?.TermID || 1;

    // Deduplicate subject-class pairs
    const rawAllocations = Array.isArray(data.allocations) ? data.allocations : [];
    const uniquePairMap = new Map<string, { subjectId: number; classId: number }>();
    for (const item of rawAllocations) {
      const sId = Number(item.subjectId);
      const cId = Number(item.classId);
      if (Number.isInteger(sId) && sId > 0 && Number.isInteger(cId) && cId > 0) {
        uniquePairMap.set(`${sId}:${cId}`, { subjectId: sId, classId: cId });
      }
    }
    const cleanAllocations = Array.from(uniquePairMap.values());
    const formMasterClassId =
      data.formMasterClassId && Number(data.formMasterClassId) > 0
        ? Number(data.formMasterClassId)
        : null;

    const provisioned = await prisma.$transaction(async (tx) => {
      const createdUser = await tx.user.create({
        data: {
          Email: emailClean,
          PasswordHash: passwordHash,
          RoleID: teacherRole.RoleID,
          IsActive: true,
        },
        select: {
          UserID: true,
          Email: true,
          RoleID: true,
          IsActive: true,
        },
      });

      // Assign Layer-2 RBAC Roles
      await tx.userRoleAssignment.upsert({
        where: {
          UserID_Role: {
            UserID: createdUser.UserID,
            Role: "TEACHER",
          },
        },
        update: {},
        create: {
          UserID: createdUser.UserID,
          Role: "TEACHER",
        },
      });

      let assignedFormMasterClass: { ClassID: number; ClassName: string; Level: string } | null = null;
      if (formMasterClassId) {
        await tx.userRoleAssignment.upsert({
          where: {
            UserID_Role: {
              UserID: createdUser.UserID,
              Role: "FORM_MASTER",
            },
          },
          update: {},
          create: {
            UserID: createdUser.UserID,
            Role: "FORM_MASTER",
          },
        });

        assignedFormMasterClass = await tx.class.update({
          where: { ClassID: formMasterClassId },
          data: { FormMasterID: createdUser.UserID },
          select: { ClassID: true, ClassName: true, Level: true },
        });
      }

      const createdMappings: any[] = [];
      for (const pair of cleanAllocations) {
        const mapped = await tx.teacher_Subject_Map.upsert({
          where: {
            TeacherID_SubjectID_ClassID_TermID: {
              TeacherID: createdUser.UserID,
              SubjectID: pair.subjectId,
              ClassID: pair.classId,
              TermID: activeTermId,
            },
          },
          update: {},
          create: {
            TeacherID: createdUser.UserID,
            SubjectID: pair.subjectId,
            ClassID: pair.classId,
            TermID: activeTerm?.TermID || null,
          },
          include: {
            Subject: true,
            Class: true,
            Term: true,
          },
        });
        createdMappings.push(mapped);
      }

      return {
        user: createdUser,
        formMasterClass: assignedFormMasterClass,
        mappings: createdMappings,
      };
    });

    await writeAuditLog({
      actorUserId: actor.UserID,
      actorRoles: Array.from(actor.roles).join(","),
      action: "TEACHER_ENROLLED_COMPLETE",
      targetTable: "User",
      targetId: String(provisioned.user.UserID),
      reason: data.staffTitle ? `Enrolled staff: ${data.staffTitle}` : "One-step teacher enrollment",
      afterState: {
        email: provisioned.user.Email,
        formMasterClass: provisioned.formMasterClass?.ClassName || null,
        subjectAllocationsCount: provisioned.mappings.length,
      },
    });

    let emailSent = false;
    if (data.sendWelcomeEmail !== false) {
      const emailRes = await sendTeacherOnboardingEmail({
        email: provisioned.user.Email,
        password: plainPassword,
        staffTitle: data.staffTitle,
        formMasterClassName: provisioned.formMasterClass?.ClassName || null,
        subjectAllocations: provisioned.mappings.map((m) => ({
          subjectName: m.Subject?.SubjectName || `Subject #${m.SubjectID}`,
          className: m.Class?.ClassName || `Class #${m.ClassID}`,
        })),
        termLabel: activeTerm ? `${activeTerm.SessionName} — ${activeTerm.TermName}` : undefined,
      }).catch(() => ({ success: false }));
      emailSent = Boolean(emailRes?.success);
    }

    revalidatePath("/portal/admin/teachers");
    revalidatePath("/portal/admin/users");
    revalidatePath("/portal/admin/classes");

    return {
      success: true,
      teacher: {
        ...provisioned.user,
        FormMasterClasses: provisioned.formMasterClass ? [provisioned.formMasterClass] : [],
        TeacherMaps: provisioned.mappings,
      },
      generatedPassword: plainPassword,
      emailSent,
    };
  } catch (error: any) {
    console.error("enrollTeacherComplete error:", error);
    return {
      success: false,
      error: error.message || "Failed to enroll teacher account",
    };
  }
}

// ==========================================
// 5. ADMISSIONS & STUDENT ENROLLMENT
// ==========================================

export async function getAdmissionApplications() {
  await requireCapability("MANAGE_STUDENTS");

  try {
    const applications = await prisma.admission_Application.findMany({
      orderBy: { createdAt: "desc" }
    });
    return { success: true, applications };
  } catch (error: any) {
    console.error("getAdmissionApplications error:", error);
    return { success: false, error: error.message || "Failed to fetch applications" };
  }
}

export async function enrollApplicantToStudent(data: {
  applicationId: number;
  classId: number;
  admissionNo?: string;
  parentContact: string;
  parentEmail?: string;
}) {
  const actor = await requireCapability("MANAGE_STUDENTS");

  try {
    const app = await prisma.admission_Application.findUnique({
      where: { id: data.applicationId }
    });

    if (!app) {
      return { success: false, error: "Application record not found." };
    }

    if (app.status === "Approved") {
      return { success: false, error: "This application has already been approved and enrolled." };
    }

    const selectedClass = await prisma.class.findUnique({
      where: { ClassID: data.classId }
    });

    if (!selectedClass) {
      return { success: false, error: "Target class arm not found." };
    }

    // Auto-generate canonical WOFS-STU-YYYY-NNNNNN Student ID transactionally if not provided
    const secrets = generateStudentInvitationSecrets();
    const plainClaimCode = secrets.plainCode;
    const claimCodeHash = secrets.codeHash;
    const claimExpiresAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000); // 14 days
    const cleanEmail = (data.parentEmail || app.parentEmail || "").trim().toLowerCase() || null;
    const cleanPhone = (data.parentContact || app.parentPhone || "").trim();

    const { student, admissionNo } = await prisma.$transaction(async (tx) => {
      // Optimistic atomic guard prevents duplicate enrollment under concurrent approvals/retries
      const lockedApp = await tx.admission_Application.updateMany({
        where: { id: data.applicationId, status: { not: "Approved" } },
        data: { status: "Approved" },
      });
      if (lockedApp.count === 0) {
        throw new Error("This application has already been approved and enrolled.");
      }

      const resolvedId =
        data.admissionNo?.trim() || (await generateNextWofsStudentId(tx));

      const createdStudent = await tx.student.create({
        data: {
          Uuid: crypto.randomUUID(),
          AdmissionNo: resolvedId,
          ClaimCodeHash: claimCodeHash,
          ClaimCodeExpiresAt: claimExpiresAt,
          FirstName: app.childFirstName,
          LastName: app.childLastName,
          Gender: app.gender,
          ClassID: data.classId,
          DateOfBirth: app.dateOfBirth,
          ParentName: app.parentName,
          ParentContact: cleanPhone,
          ParentEmail: cleanEmail,
          GuardianVerified: Boolean(cleanEmail || cleanPhone),
          RegistrationStatus: "INVITED",
          EnrolmentStatus: "ACTIVE",
          PreferredName: `${app.childFirstName} ${app.childLastName}`,
          HasPaidFees: false,
          Claims: {
            create: {
              codeHash: claimCodeHash,
              tokenHash: secrets.tokenHash,
              maskedCode: secrets.maskedCode,
              status: "ACTIVE",
              channel: "EMAIL",
              createdById: actor.UserID,
              expiresAt: claimExpiresAt,
            },
          },
        },
      });

      await tx.admission_Application.update({
        where: { id: data.applicationId },
        data: { enrolledStudentId: createdStudent.StudentID },
      });

      const activeTerm = await tx.academic_Term.findFirst({
        where: { IsActive: true },
        orderBy: { TermID: "desc" },
      });

      if (activeTerm) {
        await tx.enrollment.upsert({
          where: {
            StudentID_ClassID_TermID: {
              StudentID: createdStudent.StudentID,
              ClassID: data.classId,
              TermID: activeTerm.TermID,
            },
          },
          update: {
            Status: "ACTIVE",
          },
          create: {
            StudentID: createdStudent.StudentID,
            ClassID: data.classId,
            TermID: activeTerm.TermID,
            Status: "ACTIVE",
          },
        });

        const { ensureStudentTermInvoice } = await import("@/lib/payment-ledger");
        await ensureStudentTermInvoice(tx, {
          studentId: createdStudent.StudentID,
          termId: activeTerm.TermID,
          termLabel: `${activeTerm.SessionName} (${activeTerm.TermName})`,
          className: selectedClass.ClassName,
          level: selectedClass.Level,
        });
      }

      // Link to existing Parent account automatically if guardian email matches
      if (cleanEmail) {
        const parentUser = await tx.user.findFirst({
          where: { Email: { equals: cleanEmail, mode: "insensitive" } },
          include: { ParentProfile: true },
        });
        if (parentUser?.ParentProfile) {
          await tx.parentStudentLink.upsert({
            where: {
              ParentID_StudentID: {
                ParentID: parentUser.ParentProfile.id,
                StudentID: createdStudent.StudentID,
              },
            },
            update: {},
            create: {
              ParentID: parentUser.ParentProfile.id,
              StudentID: createdStudent.StudentID,
              Relationship: "GUARDIAN",
              IsEmergencyContact: true,
            },
          });
        }
      }

      await writeAuditLog({
        tx,
        actorId: actor.UserID,
        action: "ADMISSION_APPLICATION_APPROVED",
        entity: "Admission_Application",
        entityId: data.applicationId,
        newValue: {
          studentId: createdStudent.StudentID,
          admissionNo: resolvedId,
          classId: data.classId,
          className: selectedClass.ClassName,
          activeTermId: activeTerm?.TermID || null,
        },
      });

      const { recordIntegrationEvent } = await import("@/lib/outbox");
      await recordIntegrationEvent(tx, {
        eventType: "ADMISSION_APPROVED",
        aggregateType: "Admission_Application",
        aggregateId: String(data.applicationId),
        idempotencyKey: `admission-approved:${data.applicationId}:${resolvedId}`,
        payloadJson: {
          applicationId: data.applicationId,
          studentId: createdStudent.StudentID,
          admissionNo: resolvedId,
          classId: data.classId,
        },
        actorUserId: actor.UserID,
        processImmediatelyAsProcessed: true,
      });

      await recordIntegrationEvent(tx, {
        eventType: "STUDENT_IDENTITY_CREATED",
        aggregateType: "Student",
        aggregateId: String(createdStudent.StudentID),
        idempotencyKey: `student-identity-created:${createdStudent.StudentID}`,
        payloadJson: {
          studentId: createdStudent.StudentID,
          admissionNo: resolvedId,
          classId: data.classId,
        },
        actorUserId: actor.UserID,
        processImmediatelyAsProcessed: true,
      });

      return { student: createdStudent, admissionNo: resolvedId };
    });

    const recipientEmail = (data.parentEmail || app.parentEmail || "").trim();
    const recipientPhone = (data.parentContact || app.parentPhone || "").trim();

    const notification = await sendAdmissionDecisionNotification({
      status: "Approved",
      parentName: app.parentName,
      parentEmail: recipientEmail,
      parentPhone: recipientPhone,
      childFirstName: app.childFirstName,
      childLastName: app.childLastName,
      applyingClass: app.applyingClass,
      assignedClassName: selectedClass.ClassName,
      admissionNo,
      claimCode: plainClaimCode,
    });

    revalidatePath("/portal/admin/admissions");
    revalidatePath("/portal/admin/students");
    return {
      success: true,
      student,
      admissionNo,
      claimCode: plainClaimCode,
      emailSent: notification.emailSent,
      recipientEmail,
      recipientPhone,
      whatsappUrl: notification.whatsappUrl,
      smsUrl: notification.smsUrl,
    };
  } catch (error: any) {
    console.error("enrollApplicantToStudent error:", error);
    return { success: false, error: error.message || "Failed to enroll student" };
  }
}

export async function rejectAdmissionApplication(applicationId: number, reason?: string) {
  const actor = await requireCapability("MANAGE_STUDENTS");

  try {
    const app = await prisma.admission_Application.findUnique({
      where: { id: applicationId },
    });

    if (!app) {
      return { success: false, error: "Admission application not found." };
    }

    await prisma.admission_Application.update({
      where: { id: applicationId },
      data: { status: "Rejected" },
    });

    await writeAuditLog({
      actorId: actor.UserID,
      action: "ADMISSION_APPLICATION_REJECTED",
      entity: "Admission_Application",
      entityId: applicationId,
      oldValue: { status: app.status },
      newValue: { status: "Rejected", reason: reason || null },
    });

    const notification = await sendAdmissionDecisionNotification({
      status: "Rejected",
      parentName: app.parentName,
      parentEmail: app.parentEmail,
      parentPhone: app.parentPhone,
      childFirstName: app.childFirstName,
      childLastName: app.childLastName,
      applyingClass: app.applyingClass,
      reason,
    });

    revalidatePath("/portal/admin/admissions");
    return {
      success: true,
      emailSent: notification.emailSent,
      recipientEmail: app.parentEmail,
      recipientPhone: app.parentPhone,
      whatsappUrl: notification.whatsappUrl,
      smsUrl: notification.smsUrl,
    };
  } catch (error: any) {
    console.error("rejectAdmissionApplication error:", error);
    return { success: false, error: error.message || "Failed to reject application" };
  }
}

export async function addStudent(data: {
  firstName: string;
  lastName: string;
  email?: string;
  admissionNo?: string;
  classId: number;
  parentContact?: string;
  parentEmail?: string;
  dateOfBirth?: string;
  gender?: string;
}) {
  await requireCapability("MANAGE_STUDENTS");

  try {
    const secrets = generateStudentInvitationSecrets();
    const claimExpiresAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);

    const result = await prisma.$transaction(async (tx) => {
      const wofsStudentId =
        data.admissionNo?.trim() || (await generateNextWofsStudentId(tx));
      const cleanEmail = (data.email || data.parentEmail || "").trim().toLowerCase() || null;

      const createdStudent = await tx.student.create({
        data: {
          Uuid: crypto.randomUUID(),
          AdmissionNo: wofsStudentId,
          FirstName: data.firstName.trim(),
          LastName: data.lastName.trim(),
          Gender: data.gender || "Unspecified",
          ClassID: Number(data.classId),
          DateOfBirth: data.dateOfBirth ? new Date(data.dateOfBirth) : null,
          ParentContact: data.parentContact?.trim() || "08000000000",
          ParentEmail: cleanEmail,
          PreferredName: `${data.firstName.trim()} ${data.lastName.trim()}`,
          RegistrationStatus: "INVITED",
          EnrolmentStatus: "ACTIVE",
          ClaimCodeHash: secrets.codeHash,
          ClaimCodeExpiresAt: claimExpiresAt,
          Claims: {
            create: {
              codeHash: secrets.codeHash,
              tokenHash: secrets.tokenHash,
              maskedCode: secrets.maskedCode,
              status: "ACTIVE",
              channel: "SLIP",
              expiresAt: claimExpiresAt,
            },
          },
        },
      });

      return { student: createdStudent, wofsStudentId };
    });

    revalidatePath("/portal/admin/students");
    return {
      success: true,
      wofsStudentId: result.wofsStudentId,
      invitationCode: secrets.plainCode,
    };
  } catch (error: any) {
    console.error("Add student error:", error);
    return { error: error.message || "Failed to add student." };
  }
}

export async function deleteStudent(studentId: number) {
  const actor = await requireCapability("MANAGE_STUDENTS");
  await requireStepUpIfTotpEnabled(actor.UserID, "deleteStudent");

  try {
    const student = await prisma.student.findUnique({ where: { StudentID: studentId } });
    if (!student) throw new Error("Student not found.");

    // Soft-withdraw student rather than hard-deleting financial ledgers and academic history
    await prisma.$transaction(async (tx) => {
      await tx.student.update({
        where: { StudentID: studentId },
        data: {
          EnrolmentStatus: "WITHDRAWN",
          ClaimCodeHash: null,
          ClaimCodeExpiresAt: null,
        },
      });
      if (student.UserID) {
        await tx.user.update({
          where: { UserID: student.UserID },
          data: { IsActive: false, TokenVersion: { increment: 1 } },
        });
      }
      await tx.cbtAttempt.updateMany({
        where: { studentId, status: "ACTIVE" },
        data: {
          status: "TERMINATED",
          submittedAt: new Date(),
          terminationReason: "ENROLMENT_STATUS_WITHDRAWN",
        },
      });
      await writeAuditLog({
        tx,
        actorId: actor.UserID,
        action: "STUDENT_WITHDRAWN",
        entity: "Student",
        entityId: studentId,
        oldValue: { enrolmentStatus: student.EnrolmentStatus, admissionNo: student.AdmissionNo },
        newValue: { enrolmentStatus: "WITHDRAWN" },
      });
      const { recordIntegrationEvent } = await import("@/lib/outbox");
      await recordIntegrationEvent(tx, {
        eventType: "EXAM_ELIGIBILITY_CHANGED",
        aggregateType: "Student",
        aggregateId: String(studentId),
        idempotencyKey: `student-withdrawn:${studentId}:${Date.now()}`,
        payloadJson: {
          studentId,
          previousStatus: student.EnrolmentStatus,
          nextStatus: "WITHDRAWN",
        },
        actorUserId: actor.UserID,
      });
    });

    revalidatePath("/portal/admin/students");
    return { success: true };
  } catch (error: any) {
    console.error("Delete student error:", error);
    return { error: error.message || "Failed to withdraw student." };
  }
}

export async function deleteClass(classId: number) {
  const actor = await requireCapability("MANAGE_STRUCTURE");

  try {
    const classRecord = await prisma.class.findUnique({
      where: { ClassID: classId },
      include: { Students: true }
    });
    if (!classRecord) throw new Error("Class not found.");

    if (classRecord.Students.length > 0) {
      throw new Error("Cannot delete a class that has students in it. Move or reassign the students first.");
    }

    await prisma.class.delete({ where: { ClassID: classId } });

    await writeAuditLog({
      actorId: actor.UserID,
      action: "CLASS_DELETED",
      entity: "Class",
      entityId: classId,
      oldValue: { className: classRecord.ClassName, level: classRecord.Level },
    });

    revalidatePath("/portal/admin/classes");
    return { success: true };
  } catch (error: any) {
    console.error("Delete class error:", error);
    return { error: error.message || "Failed to delete class." };
  }
}

export async function addClass(className: string, level: string) {
  return addClassArm(className, level);
}

export async function addTeacher(email: string) {
  return createUserAccount({ email, roleName: "Teacher" });
}

export async function deleteTeacher(userId: number) {
  const actor = await requireCapability("MANAGE_USERS");
  await requireStepUpIfTotpEnabled(actor.UserID, "deleteTeacher");

  try {
    if (actor.UserID === userId) {
      throw new Error("You cannot remove your own account.");
    }

    const target = await prisma.user.findUnique({
      where: { UserID: userId },
      include: { Role: true, RoleAssignments: true },
    });
    if (!target) throw new Error("Staff account not found.");

    const isPrivilegedTarget =
      target.Role?.RoleName === "SUPER_ADMIN" ||
      target.Role?.RoleName === "Admin" ||
      target.Role?.RoleName === "PRINCIPAL" ||
      target.RoleAssignments.some((ra) => ["SUPER_ADMIN", "PRINCIPAL"].includes(ra.Role));

    if (isPrivilegedTarget && !actor.roles.has("SUPER_ADMIN") && !actor.roles.has("Admin")) {
      throw new Error("Only SUPER_ADMIN may remove privileged administrative staff.");
    }

    await prisma.$transaction(async (tx) => {
      await tx.class.updateMany({
        where: { FormMasterID: userId },
        data: { FormMasterID: null },
      });
      await tx.teacher_Subject_Map.deleteMany({ where: { TeacherID: userId } });
      await tx.userRoleAssignment.deleteMany({
        where: { UserID: userId, Role: { in: ["TEACHER", "FORM_MASTER"] } },
      });
      await tx.user.update({
        where: { UserID: userId },
        data: { IsActive: false, TokenVersion: { increment: 1 } },
      });
      await writeAuditLog({
        tx,
        actorId: actor.UserID,
        action: "TEACHER_DEACTIVATED",
        entity: "User",
        entityId: userId,
        oldValue: { email: target.Email, isActive: target.IsActive },
        newValue: { isActive: false },
      });
    });

    revalidatePath("/portal/admin/teachers");
    revalidatePath("/portal/admin/users");
    return { success: true };
  } catch (error: any) {
    console.error("Delete teacher error:", error);
    return { error: error.message || "Failed to deactivate teacher." };
  }
}

// ==========================================
// 6. STUDENT CLAIM CODE ONBOARDING (Section 4 & B.6)
// ==========================================

export async function claimStudentAccountWithCode(data: {
  admissionNo: string;
  claimCode: string;
  email: string;
  password: string;
}) {
  try {
    const admissionNo = (data.admissionNo || "").trim();
    const rawCode = (data.claimCode || "").trim().toUpperCase();
    const email = (data.email || "").trim().toLowerCase();
    const password = data.password || "";

    if (!admissionNo || !rawCode || !email || password.length < 8) {
      return {
        success: false,
        error: "Admission number, 6-character claim code, email, and a password (min 8 chars) are required.",
      };
    }

    const rl = await rateLimit(`claim_student:${admissionNo.toLowerCase()}`, 5, 900);
    if (!rl.success) {
      return {
        success: false,
        error: "Too many claim attempts for this admission number. Please wait 15 minutes.",
      };
    }

    const student = await prisma.student.findUnique({
      where: { AdmissionNo: admissionNo },
      include: {
        Claims: {
          where: { usedAt: null },
          orderBy: { expiresAt: "desc" },
          take: 1,
        },
      },
    });

    // Uniform generic error to prevent enumeration (Section 2)
    const genericClaimError = "Invalid or expired admission number / claim code combination.";

    if (!student || student.UserID) {
      return { success: false, error: genericClaimError };
    }

    const inputHash = crypto.createHash("sha256").update(rawCode).digest("hex");
    const activeClaim = student.Claims?.[0];

    if (activeClaim && activeClaim.attempts >= 5) {
      return { success: false, error: genericClaimError };
    }

    const expectedHash = activeClaim?.codeHash || student.ClaimCodeHash;
    const expiresAt = activeClaim?.expiresAt || student.ClaimCodeExpiresAt;

    if (!expectedHash || (expiresAt && new Date(expiresAt) < new Date())) {
      return { success: false, error: genericClaimError };
    }

    const isMatch = timingSafeCompare(expectedHash, inputHash);

    if (!isMatch) {
      if (activeClaim) {
        await prisma.studentClaim.update({
          where: { id: activeClaim.id },
          data: { attempts: { increment: 1 } },
        });
      }
      return { success: false, error: genericClaimError };
    }

    const passwordHash = await bcrypt.hash(password, 12);

    await prisma.$transaction(async (tx) => {
      const studentRole = await tx.role.findUnique({ where: { RoleName: "Student" } });
      if (!studentRole) throw new Error("Student role not found.");

      const user = await tx.user.create({
        data: {
          Email: email,
          PasswordHash: passwordHash,
          RoleID: studentRole.RoleID,
          IsActive: true,
        },
      });

      await tx.student.update({
        where: { StudentID: student.StudentID },
        data: {
          UserID: user.UserID,
          ClaimCodeHash: null,
          ClaimCodeExpiresAt: null,
        },
      });

      if (activeClaim) {
        await tx.studentClaim.update({
          where: { id: activeClaim.id },
          data: { usedAt: new Date() },
        });
      }

      await writeAuditLog({
        tx,
        actorId: user.UserID,
        action: "STUDENT_CLAIM_REDEEMED",
        entity: "Student",
        entityId: student.StudentID,
        newValue: { admissionNo, email },
      });
    });

    return {
      success: true,
      message: "Student account claimed and activated! You may now sign in.",
    };
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to claim student account." };
  }
}

// ==========================================
// 7. AUDIT LOG EXPLORER & HASH-CHAIN VERIFIER (Section B.6)
// ==========================================

export async function getAuditLogExplorerData(filters?: {
  search?: string;
  actionFilter?: string;
  limit?: number;
}) {
  try {
    await requireCapability("VIEW_AUDIT");

    const take = Math.min(filters?.limit || 100, 250);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const where: any = {};

    if (filters?.actionFilter && filters.actionFilter !== "ALL") {
      where.Action = filters.actionFilter;
    }

    if (filters?.search && filters.search.trim().length > 0) {
      const q = filters.search.trim();
      where.OR = [
        { Action: { contains: q, mode: "insensitive" } },
        { Entity: { contains: q, mode: "insensitive" } },
        { EntityID: { contains: q, mode: "insensitive" } },
        { Reason: { contains: q, mode: "insensitive" } },
      ];
    }

    const rows = await prisma.auditLog.findMany({
      where,
      include: {
        Actor: {
          select: { UserID: true, Email: true },
        },
      },
      orderBy: { CreatedAt: "desc" },
      take,
    });

    const serialized = rows.map((r) => ({
      id: r.id,
      ActorID: r.ActorID,
      actorEmail: r.Actor?.Email || (r.ActorID ? `User #${r.ActorID}` : "System"),
      OnBehalfOfID: r.OnBehalfOfID,
      Action: r.Action,
      Entity: r.Entity,
      EntityID: r.EntityID,
      Reason: r.Reason,
      PrevHash: r.PrevHash,
      Hash: r.Hash,
      OldValue: r.OldValue,
      NewValue: r.NewValue,
      CreatedAt: r.CreatedAt.toISOString(),
    }));

    return { success: true, logs: serialized };
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to load audit log explorer." };
  }
}

export async function verifyAuditHashChain() {
  try {
    await requireCapability("VIEW_AUDIT");

    const logs = await prisma.auditLog.findMany({
      orderBy: { CreatedAt: "asc" },
      take: 500,
    });

    let hashedCount = 0;
    let verifiedLinks = 0;
    const brokenLinks: { id: string; expectedPrevHash: string; actualPrevHash: string | null }[] = [];

    let lastHash: string | null = null;
    for (const row of logs) {
      if (!row.Hash) continue;
      hashedCount++;
      if (lastHash !== null && row.PrevHash && row.PrevHash !== "GENESIS") {
        if (row.PrevHash === lastHash) {
          verifiedLinks++;
        } else {
          brokenLinks.push({
            id: row.id,
            expectedPrevHash: lastHash,
            actualPrevHash: row.PrevHash,
          });
        }
      } else {
        verifiedLinks++;
      }
      lastHash = row.Hash;
    }

    return {
      success: true,
      totalChecked: logs.length,
      hashedCount,
      verifiedLinks,
      brokenCount: brokenLinks.length,
      brokenLinks,
      isIntact: brokenLinks.length === 0,
    };
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to verify audit hash chain." };
  }
}

export async function exportAuditLogCsv() {
  try {
    const actor = await requireCapability("VIEW_AUDIT");

    const rows = await prisma.auditLog.findMany({
      include: { Actor: { select: { Email: true } } },
      orderBy: { CreatedAt: "desc" },
      take: 500,
    });

    // Section B.6: Exports of the audit log are themselves audited!
    await writeAuditLog({
      actorId: actor.UserID,
      action: "AUDIT_LOG_EXPORTED",
      entity: "AuditLog",
      entityId: `export:${rows.length}`,
      newValue: { exportedRowCount: rows.length },
    });

    const header = "ID,CreatedAt,Actor,OnBehalfOfID,Action,Entity,EntityID,Reason,PrevHash,Hash";
    const lines = rows.map((r) =>
      [
        sanitizeCsvCell(r.id),
        sanitizeCsvCell(r.CreatedAt.toISOString()),
        sanitizeCsvCell(r.Actor?.Email || r.ActorID || "System"),
        sanitizeCsvCell(r.OnBehalfOfID ?? ""),
        sanitizeCsvCell(r.Action),
        sanitizeCsvCell(r.Entity),
        sanitizeCsvCell(r.EntityID),
        sanitizeCsvCell(r.Reason ?? ""),
        sanitizeCsvCell(r.PrevHash ?? ""),
        sanitizeCsvCell(r.Hash ?? ""),
      ].join(",")
    );

    return {
      success: true,
      csv: [header, ...lines].join("\n"),
      fileName: `WOFS_AuditLog_${new Date().toISOString().slice(0, 10)}.csv`,
    };
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to export audit log CSV." };
  }
}

// ==========================================
// 8. STEP-UP TOTP 2FA ENROLMENT & VERIFICATION (Section B.2 & Section 3)
// ==========================================

export async function initiateUserTotpEnrollment() {
  try {
    const actor = await requireActiveUser();
    const secret = generateTotpSecret();
    const encryptedSecret = encryptTotpSecret(secret);
    const otpAuthUri = buildOtpAuthUri(actor.Email, secret);
    const { plainCodes, codeHashes } = generateRecoveryCodes();

    await prisma.user.update({
      where: { UserID: actor.UserID },
      data: {
        TotpSecret: encryptedSecret,
        TotpBackupCodes: JSON.stringify(codeHashes),
      },
    });

    return {
      success: true,
      secret,
      otpAuthUri,
      recoveryCodes: plainCodes,
    };
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to initiate TOTP enrollment." };
  }
}

export async function confirmUserTotpEnrollment(code: string) {
  try {
    const actor = await requireActiveUser();
    const rl = await rateLimit(`totp_confirm:${actor.UserID}`, 5, 300);
    if (!rl.success) {
      return { success: false, error: "Too many TOTP confirmation attempts. Please wait 5 minutes." };
    }

    const user = await prisma.user.findUnique({ where: { UserID: actor.UserID } });
    if (!user?.TotpSecret) {
      return { success: false, error: "No pending TOTP secret found. Start enrollment first." };
    }

    const plainSecret = decryptTotpSecret(user.TotpSecret);
    const isValid = verifyTotpCode(plainSecret, code);
    if (!isValid) {
      return { success: false, error: "Invalid 6-digit TOTP code. Check your authenticator app clock." };
    }

    const claimed = await claimTotpCodeSingleUse(actor.UserID, code);
    if (!claimed) {
      return { success: false, error: "This TOTP code has already been used. Wait for the next 30-second window." };
    }

    // Ensure secret is stored encrypted if it wasn't already
    const encryptedSecret = user.TotpSecret.startsWith("enc:v1:")
      ? user.TotpSecret
      : encryptTotpSecret(plainSecret);

    await prisma.user.update({
      where: { UserID: actor.UserID },
      data: {
        TotpEnabled: true,
        TotpSecret: encryptedSecret,
      },
    });

    await grantStepUpSession(actor.UserID, "ALL", 300);

    await writeAuditLog({
      actorId: actor.UserID,
      action: "TOTP_2FA_ENABLED",
      entity: "User",
      entityId: actor.UserID,
      newValue: { totpEnabled: true },
    });

    return { success: true, message: "Step-up TOTP 2FA is now active on your account." };
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to confirm TOTP enrollment." };
  }
}

export async function verifyStepUpTotpAction(code: string, actionName: string) {
  try {
    const actor = await requireActiveUser();
    const rl = await rateLimit(`totp_stepup:${actor.UserID}`, 5, 300);
    if (!rl.success) {
      return {
        success: false,
        error: "Too many failed 2FA attempts. Step-up verification is locked for 5 minutes.",
      };
    }

    const user = await prisma.user.findUnique({ where: { UserID: actor.UserID } });

    if (!user?.TotpEnabled || !user.TotpSecret) {
      return {
        success: false,
        error: "Step-up TOTP is not yet enabled on your account. Enable 2FA first.",
      };
    }

    const cleanCode = (code || "").trim().toUpperCase();
    const plainSecret = decryptTotpSecret(user.TotpSecret);

    let isValid = verifyTotpCode(plainSecret, cleanCode);
    let usedRecoveryCode = false;

    if (isValid) {
      const firstUse = await claimTotpCodeSingleUse(actor.UserID, cleanCode);
      if (!firstUse) {
        return {
          success: false,
          error: "This TOTP code was already used. Please wait for the next 6-digit code.",
        };
      }
    } else if (user.TotpBackupCodes) {
      // Check if cleanCode matches a single-use recovery code hash
      try {
        const storedHashes: string[] = JSON.parse(user.TotpBackupCodes);
        if (Array.isArray(storedHashes)) {
          const inputHash = crypto.createHash("sha256").update(cleanCode).digest("hex");
          const matchIndex = storedHashes.findIndex((h) => timingSafeCompare(h, inputHash));
          if (matchIndex !== -1) {
            isValid = true;
            usedRecoveryCode = true;
            storedHashes.splice(matchIndex, 1);
            await prisma.user.update({
              where: { UserID: actor.UserID },
              data: { TotpBackupCodes: JSON.stringify(storedHashes) },
            });
          }
        }
      } catch {
        // Ignore malformed backup code JSON
      }
    }

    if (!isValid) {
      await writeAuditLog({
        actorId: actor.UserID,
        action: "STEP_UP_TOTP_FAILED",
        entity: "User",
        entityId: actor.UserID,
        newValue: { attemptedAction: actionName },
      });
      return { success: false, error: "Invalid 6-digit TOTP step-up code." };
    }

    await grantStepUpSession(actor.UserID, actionName, 300);

    await writeAuditLog({
      actorId: actor.UserID,
      action: "STEP_UP_TOTP_VERIFIED",
      entity: "User",
      entityId: actor.UserID,
      newValue: { verifiedForAction: actionName, validForMinutes: 5, usedRecoveryCode },
    });

    return {
      success: true,
      verifiedUntil: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
    };
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to verify step-up TOTP." };
  }
}

// =========================================================================
// PHASE 6.1: SELF-SERVICE TOTP STATUS, RECOVERY CODES & DISABLE WITH STEP-UP
// =========================================================================

export async function getMyTotpSecurityStatus() {
  try {
    const actor = await requireActiveUser();
    const user = await prisma.user.findUnique({
      where: { UserID: actor.UserID },
      select: {
        Email: true,
        TotpEnabled: true,
        TotpSecret: true,
        TotpBackupCodes: true,
      },
    });
    if (!user) return { success: false, error: "Account not found." };

    let remainingRecoveryCodes = 0;
    if (user.TotpBackupCodes) {
      try {
        const parsed = JSON.parse(user.TotpBackupCodes);
        if (Array.isArray(parsed)) remainingRecoveryCodes = parsed.length;
      } catch {
        remainingRecoveryCodes = 0;
      }
    }

    return {
      success: true,
      email: user.Email,
      totpEnabled: Boolean(user.TotpEnabled),
      hasPendingEnrollment: Boolean(!user.TotpEnabled && user.TotpSecret),
      remainingRecoveryCodes,
    };
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to load 2FA status." };
  }
}

export async function regenerateMyTotpRecoveryCodes(totpCode: string) {
  try {
    const actor = await requireActiveUser();
    const rl = await rateLimit(`totp_regen:${actor.UserID}`, 3, 600);
    if (!rl.success) {
      return { success: false, error: "Too many recovery regeneration requests. Wait 10 minutes." };
    }

    const user = await prisma.user.findUnique({ where: { UserID: actor.UserID } });
    if (!user?.TotpEnabled || !user.TotpSecret) {
      return { success: false, error: "Enable 2FA on your account before regenerating recovery codes." };
    }

    const cleanCode = (totpCode || "").trim();
    const plainSecret = decryptTotpSecret(user.TotpSecret);
    if (!verifyTotpCode(plainSecret, cleanCode)) {
      return { success: false, error: "Invalid 6-digit authenticator code." };
    }

    const claimed = await claimTotpCodeSingleUse(actor.UserID, cleanCode);
    if (!claimed) {
      return { success: false, error: "Code already used. Wait for the next 30-second code." };
    }

    const { plainCodes, codeHashes } = generateRecoveryCodes();
    await prisma.user.update({
      where: { UserID: actor.UserID },
      data: { TotpBackupCodes: JSON.stringify(codeHashes) },
    });

    await writeAuditLog({
      actorId: actor.UserID,
      action: "TOTP_RECOVERY_CODES_REGENERATED",
      entity: "User",
      entityId: actor.UserID,
      newValue: { recoveryCodeCount: plainCodes.length },
    });

    return {
      success: true,
      recoveryCodes: plainCodes,
      message: "New single-use recovery codes generated. Prior codes are invalidated.",
    };
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to regenerate recovery codes." };
  }
}

export async function disableMyTotpWithStepUp(totpCodeOrRecovery: string) {
  try {
    const actor = await requireActiveUser();
    const verifyRes = await verifyStepUpTotpAction(totpCodeOrRecovery, "DISABLE_OWN_TOTP_2FA");
    if (!verifyRes.success) {
      return { success: false, error: verifyRes.error || "2FA verification failed." };
    }

    await prisma.user.update({
      where: { UserID: actor.UserID },
      data: {
        TotpEnabled: false,
        TotpSecret: null,
        TotpBackupCodes: null,
      },
    });

    await writeAuditLog({
      actorId: actor.UserID,
      action: "TOTP_2FA_DISABLED",
      entity: "User",
      entityId: actor.UserID,
      newValue: { totpEnabled: false },
    });

    return { success: true, message: "2FA has been disabled on your account." };
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to disable 2FA." };
  }
}

// =========================================================================
// PHASE 2.2: ADMINISTRATOR-ISSUED SINGLE-USE STAFF INVITATIONS (StaffInvite)
// =========================================================================

const INVITABLE_STAFF_ROLES = new Set([
  "TEACHER",
  "FORM_MASTER",
  "BURSAR",
  "ADMISSIONS",
  "PRINCIPAL",
  "ADMIN",
  "SUPER_ADMIN",
]);

function mapRoleNameToLegacyBaseRole(role: string): string {
  const upper = role.toUpperCase();
  if (upper === "TEACHER" || upper === "FORM_MASTER") return "Teacher";
  return "Admin";
}

function validateStrongStaffPassword(password: string): string | null {
  if (!password || password.length < 8 || password.length > 128) {
    return "Password must be between 8 and 128 characters.";
  }
  if (!/[a-zA-Z]/.test(password) || !/\d/.test(password) || !/[!@#$%^&*(),.?":{}|<>]/.test(password)) {
    return "Password must include letters, numbers, and at least one special character.";
  }
  return null;
}

export async function issueStaffInvitation(data: {
  email: string;
  fullName?: string;
  role: string;
  capabilities?: string[];
  formMasterClassId?: number | null;
  subjectAllocations?: Array<{ subjectId: number; classId: number }>;
  expiresInDays?: number;
}) {
  try {
    const actor = await requireCapability("MANAGE_USERS");
    await requireStepUpIfTotpEnabled(actor.UserID, "issueStaffInvitation");

    const cleanEmail = (data.email || "").trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes("@")) {
      return { success: false, error: "Valid staff email address is required." };
    }

    const cleanRole = (data.role || "TEACHER").trim().toUpperCase();
    if (!INVITABLE_STAFF_ROLES.has(cleanRole)) {
      return { success: false, error: "Unsupported staff role requested." };
    }

    const existingUser = await prisma.user.findUnique({
      where: { Email: cleanEmail },
      select: { UserID: true },
    });
    if (existingUser) {
      return { success: false, error: `A user account already exists for ${cleanEmail}.` };
    }

    const rawToken = crypto.randomBytes(24).toString("hex");
    const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
    const maskedCode = `STF-****${rawToken.slice(-6).toUpperCase()}`;
    const ttlDays = Math.min(Math.max(1, Number(data.expiresInDays || 7)), 14);
    const expiresAt = new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000);
    const baseUrl = (
      process.env.NEXT_PUBLIC_APP_URL ||
      process.env.NEXTAUTH_URL ||
      "https://wofs.vercel.app"
    ).replace(/\/$/, "");
    const inviteUrl = `${baseUrl}/portal/staff-invite?token=${encodeURIComponent(rawToken)}`;

    const safeCaps = Array.isArray(data.capabilities)
      ? data.capabilities.filter((c) => ALL_CAPABILITIES.includes(c as Capability))
      : [];

    const created = await prisma.$transaction(async (tx) => {
      // Revoke any prior pending invites for this exact email
      await tx.staffInvite.updateMany({
        where: {
          email: cleanEmail,
          usedAt: null,
          revokedAt: null,
        },
        data: {
          revokedAt: new Date(),
          revokedById: actor.UserID,
          revokeReason: "SUPERSEDED_BY_NEW_INVITE",
        },
      });

      const invite = await tx.staffInvite.create({
        data: {
          email: cleanEmail,
          fullName: data.fullName?.trim() || null,
          role: cleanRole as any,
          capabilitiesJson: safeCaps.length > 0 ? safeCaps : undefined,
          formMasterClassId: data.formMasterClassId ? Number(data.formMasterClassId) : null,
          subjectAllocationsJson:
            Array.isArray(data.subjectAllocations) && data.subjectAllocations.length > 0
              ? data.subjectAllocations
              : undefined,
          tokenHash,
          maskedCode,
          invitedById: actor.UserID,
          expiresAt,
        },
      });

      await writeAuditLog({
        tx,
        actorId: actor.UserID,
        action: "STAFF_INVITE_ISSUED",
        entity: "StaffInvite",
        entityId: invite.id,
        newValue: {
          email: cleanEmail,
          role: cleanRole,
          maskedCode,
          expiresAt: expiresAt.toISOString(),
        },
      });

      const { recordIntegrationEvent } = await import("@/lib/outbox");
      await recordIntegrationEvent(tx, {
        eventType: "STAFF_INVITE_ISSUED",
        aggregateType: "StaffInvite",
        aggregateId: invite.id,
        idempotencyKey: `staff-invite-issued:${invite.id}`,
        payloadJson: { email: cleanEmail, role: cleanRole, maskedCode },
        actorUserId: actor.UserID,
        processImmediatelyAsProcessed: true,
      });

      return invite;
    });

    const { buildStaffInvitationEmail } = await import("@/lib/email");
    const { dispatchTrackedEmailBatch } = await import("@/lib/notifications");
    const tpl = buildStaffInvitationEmail({
      recipientName: data.fullName,
      roleLabel: cleanRole,
      inviteUrl,
      expiresAt,
      invitedByEmail: actor.Email,
    });
    const emailRes = await dispatchTrackedEmailBatch({
      templateKey: "STAFF_INVITATION",
      scopeKey: `staff-invite:${created.id}`,
      recipients: [cleanEmail],
      subject: tpl.subject,
      html: tpl.html,
      metadata: { inviteId: created.id, role: cleanRole },
    });

    revalidatePath("/portal/admin/teachers");
    revalidatePath("/portal/admin/users");
    return {
      success: true,
      inviteId: created.id,
      email: cleanEmail,
      maskedCode,
      inviteUrl,
      expiresAt: expiresAt.toISOString(),
      emailSent: emailRes.sentCount > 0,
    };
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to issue staff invitation." };
  }
}

export async function getStaffInvitationsList() {
  try {
    await requireCapability(["MANAGE_USERS", "MANAGE_STRUCTURE"]);
    const invites = await prisma.staffInvite.findMany({
      orderBy: { createdAt: "desc" },
      take: 40,
      select: {
        id: true,
        email: true,
        fullName: true,
        role: true,
        maskedCode: true,
        expiresAt: true,
        usedAt: true,
        revokedAt: true,
        revokeReason: true,
        createdAt: true,
      },
    });
    const nowMs = Date.now();
    return {
      success: true,
      invites: invites.map((inv) => ({
        ...inv,
        isExpired: !inv.usedAt && !inv.revokedAt && inv.expiresAt.getTime() < nowMs,
        expiresAt: inv.expiresAt.toISOString(),
        usedAt: inv.usedAt ? inv.usedAt.toISOString() : null,
        revokedAt: inv.revokedAt ? inv.revokedAt.toISOString() : null,
        createdAt: inv.createdAt.toISOString(),
      })),
    };
  } catch (error: any) {
    return { success: false, invites: [], error: error.message || "Failed to fetch staff invites." };
  }
}

export async function revokeStaffInvitation(inviteId: string, reason?: string) {
  try {
    const actor = await requireCapability("MANAGE_USERS");
    const existing = await prisma.staffInvite.findUnique({ where: { id: inviteId } });
    if (!existing) return { success: false, error: "Staff invitation not found." };
    if (existing.usedAt) return { success: false, error: "Invitation has already been redeemed." };
    if (existing.revokedAt) return { success: false, error: "Invitation is already revoked." };

    await prisma.staffInvite.update({
      where: { id: inviteId },
      data: {
        revokedAt: new Date(),
        revokedById: actor.UserID,
        revokeReason: reason?.trim() || "REVOKED_BY_ADMIN",
      },
    });

    await writeAuditLog({
      actorId: actor.UserID,
      action: "STAFF_INVITE_REVOKED",
      entity: "StaffInvite",
      entityId: inviteId,
      newValue: { email: existing.email, reason: reason?.trim() || "REVOKED_BY_ADMIN" },
    });

    revalidatePath("/portal/admin/teachers");
    revalidatePath("/portal/admin/users");
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to revoke invitation." };
  }
}

export async function validateStaffInvitationToken(rawToken: string) {
  try {
    const cleanToken = (rawToken || "").trim();
    if (!cleanToken || cleanToken.length < 16) {
      return { success: false, error: "Invalid invitation link." };
    }
    const tokenHash = crypto.createHash("sha256").update(cleanToken).digest("hex");
    const invite = await prisma.staffInvite.findUnique({ where: { tokenHash } });
    if (!invite) return { success: false, error: "Invitation link is invalid." };
    if (invite.revokedAt) return { success: false, error: "This staff invitation was revoked by an administrator." };
    if (invite.usedAt) return { success: false, error: "This invitation has already been redeemed." };
    if (invite.expiresAt < new Date()) return { success: false, error: "This invitation has expired." };

    return {
      success: true,
      email: invite.email,
      fullName: invite.fullName,
      role: invite.role,
      expiresAt: invite.expiresAt.toISOString(),
    };
  } catch (error: any) {
    return { success: false, error: error.message || "Unable to verify staff invitation." };
  }
}

export async function acceptStaffInvitation(data: {
  token: string;
  email: string;
  password: string;
  phone?: string;
}) {
  try {
    const cleanToken = (data.token || "").trim();
    const cleanEmail = (data.email || "").trim().toLowerCase();
    const { normalizeMessagingPhone } = await import("@/lib/messaging-transport");
    const cleanPhone = normalizeMessagingPhone(data.phone) || null;
    const rl = await rateLimit(`staff_invite_accept:${cleanEmail}`, 6, 600);
    if (!rl.success) {
      return { success: false, error: "Too many activation attempts. Wait 10 minutes and retry." };
    }

    const pwdErr = validateStrongStaffPassword(data.password);
    if (pwdErr) return { success: false, error: pwdErr };
    if (!cleanToken) return { success: false, error: "Invitation token is required." };

    const tokenHash = crypto.createHash("sha256").update(cleanToken).digest("hex");
    const invite = await prisma.staffInvite.findUnique({ where: { tokenHash } });
    if (!invite) return { success: false, error: "Invalid staff invitation token." };
    if (invite.revokedAt) return { success: false, error: "This invitation has been revoked." };
    if (invite.usedAt) return { success: false, error: "This invitation has already been used." };
    if (invite.expiresAt < new Date()) return { success: false, error: "This invitation has expired." };

    if (invite.email.toLowerCase() !== cleanEmail) {
      return {
        success: false,
        error: "Email mismatch: Staff invitations are locked to the email address specified by Administration.",
      };
    }

    const existingUser = await prisma.user.findUnique({ where: { Email: cleanEmail } });
    if (existingUser) {
      return { success: false, error: "An active account already exists for this email." };
    }

    const passwordHash = await bcrypt.hash(data.password, 12);
    const legacyBaseRoleName = mapRoleNameToLegacyBaseRole(invite.role);
    let baseRole = await prisma.role.findFirst({ where: { RoleName: legacyBaseRoleName } });
    if (!baseRole) {
      baseRole = await prisma.role.create({
        data: { RoleName: legacyBaseRoleName, Permissions: "{}" },
      });
    }

    const activeTerm = await prisma.academic_Term.findFirst({
      where: { IsActive: true },
      orderBy: { TermID: "desc" },
    });

    const createdUser = await prisma.$transaction(async (tx) => {
      // Atomic single-use claim on StaffInvite
      const claimed = await tx.staffInvite.updateMany({
        where: {
          id: invite.id,
          usedAt: null,
          revokedAt: null,
          expiresAt: { gt: new Date() },
        },
        data: { usedAt: new Date() },
      });
      if (claimed.count === 0) {
        throw new Error("Invitation could not be claimed (already used, revoked, or expired).");
      }

      const caps: Capability[] = Array.isArray(invite.capabilitiesJson)
        ? (invite.capabilitiesJson as string[]).filter((c): c is Capability =>
            (ALL_CAPABILITIES as readonly string[]).includes(c)
          )
        : [];

      const user = await tx.user.create({
        data: {
          Uuid: crypto.randomUUID(),
          Email: cleanEmail,
          Phone: cleanPhone,
          PasswordHash: passwordHash,
          RoleID: baseRole.RoleID,
          IsActive: true,
          Capabilities: caps,
          RoleAssignments: {
            create: {
              Role: invite.role,
              AssignedBy: `INVITE:${invite.invitedById}`,
            },
          },
        },
      });

      if (invite.formMasterClassId) {
        await tx.class.update({
          where: { ClassID: invite.formMasterClassId },
          data: { FormMasterID: user.UserID },
        });
      }

      const allocs = Array.isArray(invite.subjectAllocationsJson)
        ? (invite.subjectAllocationsJson as Array<{ subjectId: number; classId: number }>)
        : [];
      for (const a of allocs) {
        const sid = Number(a.subjectId);
        const cid = Number(a.classId);
        if (sid > 0 && cid > 0) {
          await tx.teacher_Subject_Map.create({
            data: {
              TeacherID: user.UserID,
              SubjectID: sid,
              ClassID: cid,
              TermID: activeTerm?.TermID || null,
            },
          });
        }
      }

      await writeAuditLog({
        tx,
        actorId: user.UserID,
        action: "STAFF_INVITE_REDEEMED",
        entity: "StaffInvite",
        entityId: invite.id,
        newValue: {
          userId: user.UserID,
          email: cleanEmail,
          role: invite.role,
          formMasterClassId: invite.formMasterClassId,
          allocationsCount: allocs.length,
        },
      });

      const { recordIntegrationEvent } = await import("@/lib/outbox");
      await recordIntegrationEvent(tx, {
        eventType: "STAFF_INVITE_REDEEMED",
        aggregateType: "User",
        aggregateId: String(user.UserID),
        idempotencyKey: `staff-invite-redeemed:${invite.id}`,
        payloadJson: { userId: user.UserID, email: cleanEmail, role: invite.role },
        actorUserId: user.UserID,
        processImmediatelyAsProcessed: true,
      });

      return user;
    });

    revalidatePath("/portal/admin/teachers");
    revalidatePath("/portal/admin/users");
    return {
      success: true,
      email: createdUser.Email,
      role: invite.role,
      message: "Staff account activated! You can now sign in with your new password.",
    };
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to accept staff invitation." };
  }
}

