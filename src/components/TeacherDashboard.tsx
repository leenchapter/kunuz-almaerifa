import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  BookMarked,
  Check,
  ChevronDown,
  ChevronUp,
  Lock,
  LogOut,
  Plus,
  Save,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Unlock,
  UserPlus,
  Users,
  Volume2,
  X,
} from 'lucide-react';
import type {
  ReadingPassage,
  ReadingSubmission,
  StudentLevel,
  StudentWithLatestSubmission,
  TeacherInfo,
} from '../types.ts';
import { BotanicalImage } from './BotanicalDecor.tsx';
import { WeeklyProgressReport } from './WeeklyProgressReport.tsx';

interface TeacherSessionState {
  token: string;
  teacher: TeacherInfo;
  actionPinVerified?: boolean;
}

interface TeacherDashboardProps {
  session: TeacherSessionState | null;
  onAuthenticated: (session: TeacherSessionState) => void;
  onActionPinVerified: () => void;
  onLogout: () => void;
}

const LEVELS: StudentLevel[] = ['مبتدئة', 'متوسطة', 'متقدمة', 'متميزة'];
const LOCKOUT_MESSAGE = 'تم إيقاف المحاولة مؤقتاً حفاظاً على أمان البيانات';

function formatSeconds(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

interface LocalStudentMeta {
  level?: StudentLevel;
  needsSummary?: string;
  focusWords?: string[];
}

function getLocalMetaKey(teacherId: string): string {
  return `kunooz_student_meta_${teacherId}`;
}

function readLocalStudentMeta(teacherId: string): Record<string, LocalStudentMeta> {
  try {
    const raw = window.localStorage.getItem(getLocalMetaKey(teacherId));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, LocalStudentMeta>) : {};
  } catch {
    return {};
  }
}

function writeLocalStudentMeta(teacherId: string, map: Record<string, LocalStudentMeta>): void {
  try {
    window.localStorage.setItem(getLocalMetaKey(teacherId), JSON.stringify(map));
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

function mergeLocalStudentMeta(
  teacherId: string,
  list: StudentWithLatestSubmission[],
): StudentWithLatestSubmission[] {
  const metaMap = readLocalStudentMeta(teacherId);
  return list.map((s) => {
    const meta = metaMap[s.id];
    if (!meta) return s;
    return {
      ...s,
      level: meta.level ?? s.level,
      needsSummary: s.needsSummary || meta.needsSummary || '',
      focusWords: s.focusWords.length > 0 ? s.focusWords : meta.focusWords ?? [],
    };
  });
}

const ACTIVE_TEXT_KEY = 'kunooz_active_text_id';

function readLocalActiveTextId(): string {
  try {
    return window.localStorage.getItem(ACTIVE_TEXT_KEY) || '';
  } catch {
    return '';
  }
}

function writeLocalActiveTextId(textId: string): void {
  try {
    if (textId) {
      window.localStorage.setItem(ACTIVE_TEXT_KEY, textId);
    } else {
      window.localStorage.removeItem(ACTIVE_TEXT_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

function applyLocalActiveText(list: ReadingPassage[]): ReadingPassage[] {
  const localActiveId = readLocalActiveTextId();
  if (!localActiveId || !list.some((p) => p.id === localActiveId)) return list;
  return list.map((p) => ({ ...p, isActive: p.id === localActiveId }));
}

function formatArabicDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat('ar-SA', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export const TeacherDashboard: React.FC<TeacherDashboardProps> = ({
  session,
  onAuthenticated,
  onActionPinVerified,
  onLogout,
}) => {
  const token = session?.token ?? null;
  const currentTeacher = session?.teacher ?? null;

  const [codeInput, setCodeInput] = useState('');
  const [loginError, setLoginError] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);
  const [remainingAttempts, setRemainingAttempts] = useState<number>(3);
  const [lockedUntil, setLockedUntil] = useState<number>(0);
  const [lockSecondsLeft, setLockSecondsLeft] = useState<number>(0);
  const [supabaseNotice, setSupabaseNotice] = useState<string>('');

  const [activeTab, setActiveTab] = useState<'students' | 'weekly' | 'passages'>('students');
  const [students, setStudents] = useState<StudentWithLatestSubmission[]>([]);
  const [passages, setPassages] = useState<ReadingPassage[]>([]);
  const [submissions, setSubmissions] = useState<ReadingSubmission[]>([]);
  const [loadingData, setLoadingData] = useState(false);
  const [dashboardError, setDashboardError] = useState('');
  const [dashboardErrorDetails, setDashboardErrorDetails] = useState('');
  const [statusNotice, setStatusNotice] = useState('');

  const [newStudentName, setNewStudentName] = useState('');
  const [newStudentLevel, setNewStudentLevel] = useState<StudentLevel>('مبتدئة');
  const [addingStudent, setAddingStudent] = useState(false);

  const [editingNeeds, setEditingNeeds] = useState<Record<string, string>>({});
  const [newWordInputs, setNewWordInputs] = useState<Record<string, string>>({});
  const [expandedStudentId, setExpandedStudentId] = useState<string | null>(null);
  const [confirmDeleteStudentId, setConfirmDeleteStudentId] = useState<string | null>(null);
  const [analyzingStudentId, setAnalyzingStudentId] = useState<string | null>(null);
  const [audioUrls, setAudioUrls] = useState<Record<string, string>>({});
  const [loadingAudioId, setLoadingAudioId] = useState<string | null>(null);

  const [newPassageTitle, setNewPassageTitle] = useState('');
  const [newPassageLevel, setNewPassageLevel] = useState<StudentLevel>('متوسطة');
  const [newPassageText, setNewPassageText] = useState('');
  const [addingPassage, setAddingPassage] = useState(false);

  const [actionPinVerified, setActionPinVerified] = useState<boolean>(
    Boolean(session?.actionPinVerified),
  );
  const [actionModalOpen, setActionModalOpen] = useState(false);
  const [pendingActionLabel, setPendingActionLabel] = useState('');
  const [actionPinInput, setActionPinInput] = useState('');
  const [actionPinError, setActionPinError] = useState('');
  const [verifyingActionPin, setVerifyingActionPin] = useState(false);
  const pendingActionRef = useRef<(() => Promise<void>) | null>(null);
  const actionPinInputRef = useRef<HTMLInputElement | null>(null);

  const isLocked = lockSecondsLeft > 0;

  useEffect(() => {
    setActionPinVerified(Boolean(session?.actionPinVerified));
  }, [session?.actionPinVerified, session?.token]);

  useEffect(() => {
    if (!actionModalOpen) return;
    const focusTimer = window.setTimeout(() => {
      actionPinInputRef.current?.focus();
    }, 30);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !verifyingActionPin) {
        pendingActionRef.current = null;
        setActionModalOpen(false);
        setActionPinInput('');
        setActionPinError('');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [actionModalOpen, verifyingActionPin]);

  useEffect(() => {
    if (token) return;
    let active = true;
    const loadLockStatus = async () => {
      try {
        const res = await fetch('/api/teacher/lock-status');
        if (!res.ok) return;
        const data = await res.json();
        if (!active) return;
        if (typeof data.remainingAttempts === 'number') {
          setRemainingAttempts(data.remainingAttempts);
        }
        if (data.locked && data.lockedUntil) {
          setLockedUntil(Number(data.lockedUntil));
          setLockSecondsLeft(Math.max(1, Math.ceil((Number(data.lockedUntil) - Date.now()) / 1000)));
          setLoginError(data.message || LOCKOUT_MESSAGE);
        }
        if (data.supabase && !data.supabase.configured) {
          setSupabaseNotice(
            data.supabase.message ||
              'يرجى ضبط SUPABASE_URL و SUPABASE_SERVICE_ROLE_KEY في إعدادات الأسرار.',
          );
        } else {
          setSupabaseNotice('');
        }
      } catch {
        // Ignore transient status fetch error
      }
    };
    loadLockStatus();
    return () => {
      active = false;
    };
  }, [token]);

  useEffect(() => {
    if (!lockedUntil) {
      setLockSecondsLeft(0);
      return;
    }
    const updateCountdown = () => {
      const remaining = Math.ceil((lockedUntil - Date.now()) / 1000);
      if (remaining <= 0) {
        setLockedUntil(0);
        setLockSecondsLeft(0);
        setRemainingAttempts(3);
        setLoginError('');
      } else {
        setLockSecondsLeft(remaining);
      }
    };
    updateCountdown();
    const timer = window.setInterval(updateCountdown, 1000);
    return () => window.clearInterval(timer);
  }, [lockedUntil]);

  const fetchDashboard = async (authToken: string) => {
    setLoadingData(true);
    setDashboardError('');
    setDashboardErrorDetails('');
    try {
      const res = await fetch('/api/teacher/dashboard', {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (res.status === 401) {
        onLogout();
        return;
      }
      const data = await res.json();
      if (!res.ok) {
        setDashboardError(data.error || 'تعذر تحميل بيانات لوحة التحكم من Supabase.');
        setDashboardErrorDetails(typeof data.details === 'string' ? data.details : '');
        return;
      }
      const rawStudents = (data.students ?? []) as StudentWithLatestSubmission[];
      const teacherId = (data.teacher?.id as string | undefined) || currentTeacher?.id || '';
      const fetchedStudents = teacherId ? mergeLocalStudentMeta(teacherId, rawStudents) : rawStudents;
      setStudents(fetchedStudents);
      setPassages(applyLocalActiveText((data.passages ?? []) as ReadingPassage[]));
      setSubmissions((data.submissions ?? []) as ReadingSubmission[]);
      if (typeof data.actionPinVerified === 'boolean') {
        setActionPinVerified(data.actionPinVerified);
        if (data.actionPinVerified) {
          onActionPinVerified();
        }
      }

      const needsMap: Record<string, string> = {};
      for (const s of fetchedStudents) {
        needsMap[s.id] = s.needsSummary;
      }
      setEditingNeeds(needsMap);
    } catch {
      setDashboardError('تعذر الاتصال بالخادم.');
    } finally {
      setLoadingData(false);
    }
  };

  useEffect(() => {
    if (token) {
      fetchDashboard(token);
    }
  }, [token]);

  const showTempNotice = (msg: string) => {
    setStatusNotice(msg);
    window.setTimeout(() => {
      setStatusNotice((prev) => (prev === msg ? '' : prev));
    }, 3500);
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLocked) return;

    const cleanCode = codeInput.trim();
    if (cleanCode.length < 4) {
      setLoginError('يرجى إدخال رمز الدخول السري المكون من 4 إلى 12 رقماً.');
      return;
    }

    setLoggingIn(true);
    setLoginError('');
    try {
      const res = await fetch('/api/teacher/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: cleanCode }),
      });
      const data = await res.json();

      if (res.status === 429 || data.locked) {
        const until = Number(data.lockedUntil) || Date.now() + 10 * 60 * 1000;
        setLockedUntil(until);
        setLockSecondsLeft(Math.max(1, Math.ceil((until - Date.now()) / 1000)));
        setRemainingAttempts(0);
        setCodeInput('');
        setLoginError(data.error || LOCKOUT_MESSAGE);
        return;
      }

      if (!res.ok || !data.token || !data.teacher) {
        if (typeof data.remainingAttempts === 'number') {
          setRemainingAttempts(data.remainingAttempts);
        }
        if (res.status === 503) {
          setSupabaseNotice(data.error || '');
        }
        setLoginError(data.error || 'رمز الدخول غير صحيح.');
        return;
      }

      setCodeInput('');
      setLockedUntil(0);
      setLockSecondsLeft(0);
      setRemainingAttempts(3);
      setLoginError('');
      setActionPinVerified(Boolean(data.actionPinVerified));
      onAuthenticated({
        token: data.token,
        teacher: data.teacher,
        actionPinVerified: Boolean(data.actionPinVerified),
      });
    } catch {
      setLoginError('تعذر الاتصال بالخادم للتحقق من الرمز، يرجى المحاولة مجدداً.');
    } finally {
      setLoggingIn(false);
    }
  };

  const openActionPinModal = (label: string, action: () => Promise<void>) => {
    pendingActionRef.current = action;
    setPendingActionLabel(label);
    setActionPinInput('');
    setActionPinError('');
    setActionModalOpen(true);
  };

  const closeActionPinModal = () => {
    if (verifyingActionPin) return;
    pendingActionRef.current = null;
    setActionModalOpen(false);
    setActionPinInput('');
    setActionPinError('');
  };

  const runProtectedAction = async (label: string, action: () => Promise<void>) => {
    if (actionPinVerified) {
      await action();
      return;
    }
    openActionPinModal(label, action);
  };

  const handleVerifyActionPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    const cleanPin = actionPinInput.trim();
    if (!/^\d{6}$/.test(cleanPin)) {
      setActionPinError('يرجى إدخال رمز تحكم صحيح مكون من 6 أرقام.');
      return;
    }

    setVerifyingActionPin(true);
    setActionPinError('');
    try {
      const res = await fetch('/api/teacher/verify-action-pin', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ actionPin: cleanPin }),
      });
      if (res.status === 401) {
        closeActionPinModal();
        onLogout();
        return;
      }
      const data = await res.json();
      if (!res.ok || !data.verified) {
        setActionPinError(data.error || 'رمز التحكم الداخلي غير صحيح، تم إيقاف التعديل.');
        setActionPinInput('');
        window.setTimeout(() => actionPinInputRef.current?.focus(), 20);
        return;
      }

      setActionPinVerified(true);
      onActionPinVerified();
      setActionModalOpen(false);
      setActionPinInput('');
      setActionPinError('');

      const nextAction = pendingActionRef.current;
      pendingActionRef.current = null;
      if (nextAction) {
        await nextAction();
      } else {
        showTempNotice('تم تفعيل صلاحية التعديل لهذه الجلسة بنجاح.');
      }
    } catch {
      setActionPinError('تعذر الاتصال بالخادم للتحقق من رمز التحكم، يرجى المحاولة مجدداً.');
    } finally {
      setVerifyingActionPin(false);
    }
  };

  const handleLogoutClick = async () => {
    if (token) {
      try {
        await fetch('/api/teacher/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch {
        // Proceed clearing client session even if network call fails
      }
    }
    Object.values(audioUrls).forEach((url) => URL.revokeObjectURL(url));
    setAudioUrls({});
    setStudents([]);
    setSubmissions([]);
    setPassages([]);
    pendingActionRef.current = null;
    setActionModalOpen(false);
    setActionPinVerified(false);
    onLogout();
  };

  const executeAddStudent = async (name: string, level: StudentLevel) => {
    if (!token) return;
    setDashboardError('');
    setDashboardErrorDetails('');
    setAddingStudent(true);
    try {
      const res = await fetch('/api/teacher/students', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ name, level }),
      });
      if (res.status === 401) {
        onLogout();
        return;
      }
      const data = await res.json();
      if (res.status === 403 && data.actionPinRequired) {
        setActionPinVerified(false);
        openActionPinModal('إضافة طالبة جديدة', () => executeAddStudent(name, level));
        return;
      }
      if (!res.ok) {
        setDashboardError(data.error || 'تعذر إضافة الطالبة.');
        setDashboardErrorDetails(typeof data.details === 'string' ? data.details : '');
        return;
      }
      const rawStudents = (data.students ?? []) as StudentWithLatestSubmission[];
      const teacherId = currentTeacher?.id || '';
      if (teacherId) {
        const added = rawStudents.find((s) => s.name.trim() === name.trim());
        if (added) {
          const metaMap = readLocalStudentMeta(teacherId);
          metaMap[added.id] = { ...(metaMap[added.id] ?? {}), level };
          writeLocalStudentMeta(teacherId, metaMap);
        }
      }
      const nextStudents = teacherId ? mergeLocalStudentMeta(teacherId, rawStudents) : rawStudents;
      setStudents(nextStudents);
      if (Array.isArray(data.submissions)) {
        setSubmissions(data.submissions as ReadingSubmission[]);
      }
      const needsMap = { ...editingNeeds };
      for (const s of nextStudents) {
        if (needsMap[s.id] === undefined) needsMap[s.id] = s.needsSummary;
      }
      setEditingNeeds(needsMap);
      setNewStudentName('');
      showTempNotice(`تم حفظ الطالبة "${name}" في قاعدة البيانات بنجاح.`);
    } catch {
      setDashboardError('حدث خطأ أثناء إضافة الطالبة.');
    } finally {
      setAddingStudent(false);
    }
  };

  const handleAddStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setDashboardError('');
    setDashboardErrorDetails('');
    const trimmed = newStudentName.trim();
    if (!trimmed) {
      setDashboardError('يرجى كتابة اسم الطالبة أولاً.');
      return;
    }
    const level = newStudentLevel;
    await runProtectedAction(`إضافة الطالبة «${trimmed}»`, () => executeAddStudent(trimmed, level));
  };

  const updateStudent = async (
    studentId: string,
    patch: { level?: StudentLevel; needsSummary?: string; focusWords?: string[] },
    noticeText?: string,
  ) => {
    if (!token) return;
    setDashboardError('');
    setDashboardErrorDetails('');
    try {
      const res = await fetch(`/api/teacher/students/${studentId}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(patch),
      });
      if (res.status === 401) {
        onLogout();
        return;
      }
      const data = await res.json();
      if (!res.ok) {
        setDashboardError(data.error || 'تعذر حفظ التحديث.');
        setDashboardErrorDetails(typeof data.details === 'string' ? data.details : '');
        return;
      }
      const teacherId = currentTeacher?.id || '';
      if (teacherId) {
        const metaMap = readLocalStudentMeta(teacherId);
        metaMap[studentId] = {
          ...(metaMap[studentId] ?? {}),
          ...(patch.level !== undefined ? { level: patch.level } : {}),
          ...(patch.needsSummary !== undefined ? { needsSummary: patch.needsSummary } : {}),
          ...(patch.focusWords !== undefined ? { focusWords: patch.focusWords } : {}),
        };
        writeLocalStudentMeta(teacherId, metaMap);
      }
      const rawStudents = (data.students ?? []) as StudentWithLatestSubmission[];
      const nextStudents = teacherId ? mergeLocalStudentMeta(teacherId, rawStudents) : rawStudents;
      setStudents(nextStudents);
      if (noticeText) {
        showTempNotice(
          data.savedLocallyOnly
            ? `${noticeText} (تم الحفظ على هذا الجهاز)`
            : noticeText,
        );
      }
    } catch {
      setDashboardError('تعذر الاتصال بالخادم لحفظ التعديل.');
    }
  };

  const executeDeleteStudent = async (studentId: string) => {
    if (!token) return;
    setDashboardError('');
    setDashboardErrorDetails('');
    try {
      const res = await fetch(`/api/teacher/students/${studentId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401) {
        onLogout();
        return;
      }
      const data = await res.json();
      if (res.status === 403 && data.actionPinRequired) {
        setActionPinVerified(false);
        openActionPinModal('حذف سجل طالبة', () => executeDeleteStudent(studentId));
        return;
      }
      if (!res.ok) {
        setDashboardError(data.error || 'تعذر حذف السجل.');
        setDashboardErrorDetails(typeof data.details === 'string' ? data.details : '');
        return;
      }
      const teacherId = currentTeacher?.id || '';
      if (teacherId) {
        const metaMap = readLocalStudentMeta(teacherId);
        delete metaMap[studentId];
        writeLocalStudentMeta(teacherId, metaMap);
      }
      const rawStudents = (data.students ?? []) as StudentWithLatestSubmission[];
      setStudents(teacherId ? mergeLocalStudentMeta(teacherId, rawStudents) : rawStudents);
      setSubmissions((prev) => prev.filter((sub) => sub.studentId !== studentId));
      setConfirmDeleteStudentId(null);
      showTempNotice('تمت إزالة السجل من قاعدة البيانات.');
    } catch {
      setDashboardError('حدث خطأ أثناء الحذف.');
    }
  };

  const handleDeleteStudent = async (studentId: string) => {
    const targetName = students.find((s) => s.id === studentId)?.name;
    const label = targetName ? `حذف سجل الطالبة «${targetName}»` : 'حذف سجل طالبة';
    await runProtectedAction(label, () => executeDeleteStudent(studentId));
  };

  const handleAddFocusWord = async (student: StudentWithLatestSubmission) => {
    const word = (newWordInputs[student.id] ?? '').trim();
    if (!word) return;
    const nextWords = Array.from(new Set([...student.focusWords, word]));
    setNewWordInputs((prev) => ({ ...prev, [student.id]: '' }));
    await updateStudent(student.id, { focusWords: nextWords }, 'تمت إضافة كلمة التركيز.');
  };

  const handleRemoveFocusWord = async (student: StudentWithLatestSubmission, wordToRemove: string) => {
    const nextWords = student.focusWords.filter((w) => w !== wordToRemove);
    await updateStudent(student.id, { focusWords: nextWords });
  };

  const executeAddPassage = async (title: string, level: StudentLevel, text: string) => {
    if (!token) return;
    setDashboardError('');
    setDashboardErrorDetails('');
    setAddingPassage(true);
    try {
      const res = await fetch('/api/teacher/passages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ title, level, text, setActive: true }),
      });
      if (res.status === 401) {
        onLogout();
        return;
      }
      const data = await res.json();
      if (res.status === 403 && data.actionPinRequired) {
        setActionPinVerified(false);
        openActionPinModal('إضافة نص قراءة واعتماده', () => executeAddPassage(title, level, text));
        return;
      }
      if (!res.ok) {
        setDashboardError(data.error || 'تعذر إضافة النص.');
        setDashboardErrorDetails(typeof data.details === 'string' ? data.details : '');
        return;
      }
      const nextPassages = (data.passages ?? []) as ReadingPassage[];
      const activeAdded = nextPassages.find((p) => p.isActive);
      if (activeAdded) writeLocalActiveTextId(activeAdded.id);
      setPassages(nextPassages);
      setNewPassageTitle('');
      setNewPassageText('');
      showTempNotice('تم حفظ النص في قاعدة البيانات واعتماده للقراءة.');
    } catch {
      setDashboardError('تعذر إضافة النص.');
    } finally {
      setAddingPassage(false);
    }
  };

  const handleAddPassage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setDashboardError('');
    setDashboardErrorDetails('');
    const title = newPassageTitle.trim();
    const text = newPassageText.trim();
    const level = newPassageLevel;
    if (!title || !text) {
      setDashboardError('يرجى إدخال عنوان النص ومحتواه.');
      return;
    }
    await runProtectedAction(`إضافة واعتماد النص «${title}»`, () =>
      executeAddPassage(title, level, text),
    );
  };

  const executeActivatePassage = async (passageId: string) => {
    if (!token) return;
    setDashboardError('');
    setDashboardErrorDetails('');
    try {
      const res = await fetch(`/api/teacher/passages/${passageId}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ isActive: true }),
      });
      if (res.status === 401) {
        onLogout();
        return;
      }
      const data = await res.json();
      if (res.status === 403 && data.actionPinRequired) {
        setActionPinVerified(false);
        openActionPinModal('اعتماد نص قراءة', () => executeActivatePassage(passageId));
        return;
      }
      if (!res.ok) {
        setDashboardError(data.error || 'تعذر تفعيل النص.');
        setDashboardErrorDetails(typeof data.details === 'string' ? data.details : '');
        return;
      }
      writeLocalActiveTextId(passageId);
      setPassages(applyLocalActiveText((data.passages ?? []) as ReadingPassage[]));
      showTempNotice('تم اعتماد النص الجديد للقراءة.');
    } catch {
      setDashboardError('تعذر تفعيل النص.');
    }
  };

  const handleActivatePassage = async (passageId: string) => {
    const title = passages.find((p) => p.id === passageId)?.title;
    const label = title ? `اعتماد النص «${title}» للقراءة` : 'اعتماد نص قراءة';
    await runProtectedAction(label, () => executeActivatePassage(passageId));
  };

  const executeDeletePassage = async (passageId: string) => {
    if (!token) return;
    setDashboardError('');
    setDashboardErrorDetails('');
    try {
      const res = await fetch(`/api/teacher/passages/${passageId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401) {
        onLogout();
        return;
      }
      const data = await res.json();
      if (res.status === 403 && data.actionPinRequired) {
        setActionPinVerified(false);
        openActionPinModal('حذف نص قراءة', () => executeDeletePassage(passageId));
        return;
      }
      if (!res.ok) {
        setDashboardError(data.error || 'تعذر حذف النص.');
        setDashboardErrorDetails(typeof data.details === 'string' ? data.details : '');
        return;
      }
      setPassages((data.passages ?? []) as ReadingPassage[]);
      showTempNotice('تم حذف النص.');
    } catch {
      setDashboardError('تعذر حذف النص.');
    }
  };

  const handleDeletePassage = async (passageId: string) => {
    const title = passages.find((p) => p.id === passageId)?.title;
    const label = title ? `حذف النص «${title}»` : 'حذف نص قراءة';
    await runProtectedAction(label, () => executeDeletePassage(passageId));
  };

  const handleLoadStudentAudio = async (submissionId: string) => {
    if (!token || audioUrls[submissionId]) return;
    setLoadingAudioId(submissionId);
    setDashboardError('');
    try {
      const res = await fetch(`/api/teacher/audio/${submissionId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401) {
        onLogout();
        return;
      }
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        setDashboardError(errData.error || 'تعذر تحميل التسجيل الصوتي.');
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      setAudioUrls((prev) => ({ ...prev, [submissionId]: url }));
    } catch {
      setDashboardError('تعذر تحميل التسجيل الصوتي من الخادم.');
    } finally {
      setLoadingAudioId(null);
    }
  };

  const handleGeneratePedagogicalAdvice = async (student: StudentWithLatestSubmission) => {
    if (!token) return;
    setAnalyzingStudentId(student.id);
    setDashboardError('');
    try {
      const res = await fetch(`/api/teacher/students/${student.id}/pedagogical-advice`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
      });
      if (res.status === 401) {
        onLogout();
        return;
      }
      const data = await res.json();
      if (!res.ok) {
        setDashboardError(data.error || 'تعذر توليد النصائح التربوية عبر Gemini.');
        return;
      }
      if (Array.isArray(data.students)) {
        setStudents(data.students as StudentWithLatestSubmission[]);
      }
      showTempNotice(`تم تحليل قراءة ${student.name} وتوليد النصائح التربوية المخصصة عبر Gemini.`);
    } catch {
      setDashboardError('تعذر الاتصال بالخادم لتوليد النصائح التربوية.');
    } finally {
      setAnalyzingStudentId(null);
    }
  };

  const handleApplyAdviceToRecord = async (student: StudentWithLatestSubmission) => {
    const report = student.pedagogicalReport;
    if (!report) return;
    const mergedWords = Array.from(new Set([...student.focusWords, ...report.recommendedFocusWords]));
    setEditingNeeds((prev) => ({ ...prev, [student.id]: report.pedagogicalAdvice }));
    await updateStudent(
      student.id,
      {
        needsSummary: report.pedagogicalAdvice,
        focusWords: mergedWords,
        level: report.recommendedLevel,
      },
      `تم اعتماد النصيحة التربوية وكلمات التركيز في سجل ${student.name}.`,
    );
  };

  if (!token || !currentTeacher) {
    return (
      <section className="max-w-lg mx-auto bg-[#F5F1FA] border border-[#D4C8E8] rounded-2xl p-6 sm:p-9 shadow-sm space-y-5">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-xl bg-[#E5DDF2] text-[#654597] flex items-center justify-center shrink-0">
            <Lock className="w-5 h-5" />
          </div>
          <div>
            <h2 className="font-editorial text-2xl font-bold text-[#261C3D]">
              دخول لوحة المعلمة
            </h2>
            <p className="text-xs text-[#4D406B]">
              أدخلي رمز الدخول السري للوصول إلى طالباتكِ وسجل القراءات
            </p>
          </div>
        </div>

        {supabaseNotice && (
          <div
            role="status"
            className="flex items-start gap-2.5 p-3.5 rounded-xl bg-[#F3E9D8] border border-[#DFCCA8] text-[#6B4E1A] text-xs leading-relaxed"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{supabaseNotice}</span>
          </div>
        )}

        <form onSubmit={handleLogin} className="space-y-4">
          <div>
            <label htmlFor="teacher-secret-code" className="block text-sm font-medium text-[#261C3D] mb-2">
              رمز الدخول السري
            </label>
            <input
              id="teacher-secret-code"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={12}
              disabled={isLocked || loggingIn}
              value={codeInput}
              onChange={(e) => {
                const ascii = e.target.value
                  .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
                  .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
                const digitsOnly = ascii.replace(/\D/g, '').slice(0, 12);
                setCodeInput(digitsOnly);
                if (loginError && !isLocked) setLoginError('');
              }}
              placeholder="••••••"
              className="w-full px-4 py-3 rounded-xl bg-[#EFEAF7] border border-[#D4C8E8] text-[#261C3D] text-center text-xl font-timer tracking-[0.4em] placeholder:tracking-[0.2em] focus:outline-none focus:ring-2 focus:ring-[#654597] disabled:opacity-60"
            />
          </div>

          {isLocked ? (
            <div
              role="alert"
              className="flex items-start gap-2.5 p-4 rounded-xl bg-[#F1DCE3] border border-[#DFC0CA] text-[#7D2943] text-sm leading-relaxed"
            >
              <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-semibold">{LOCKOUT_MESSAGE}</p>
                <p className="text-xs font-timer">
                  الوقت المتبقي لإعادة المحاولة: {formatSeconds(lockSecondsLeft)}
                </p>
              </div>
            </div>
          ) : loginError ? (
            <div
              role="alert"
              className="flex items-center gap-2 p-3 rounded-xl bg-[#F1DCE3] border border-[#DFC0CA] text-[#7D2943] text-sm"
            >
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{loginError}</span>
            </div>
          ) : (
            <p className="text-xs text-[#6C5E8A]">
              لحماية البيانات، يتم إيقاف الدخول مؤقتاً لمدة 10 دقائق عند إدخال الرمز بشكل خاطئ 3 مرات متتالية.
              {remainingAttempts < 3 ? ` (المحاولات المتبقية: ${remainingAttempts})` : ''}
            </p>
          )}

          <button
            type="submit"
            disabled={isLocked || loggingIn || codeInput.length < 4}
            className="w-full py-3 px-6 rounded-xl bg-[#654597] hover:bg-[#533680] disabled:opacity-55 text-[#F7F4FC] font-medium text-sm transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
          >
            {isLocked
              ? `تم القفل مؤقتاً (${formatSeconds(lockSecondsLeft)})`
              : loggingIn
                ? 'جاري التحقق من الرمز...'
                : 'دخول إلى لوحة المعلمة'}
          </button>
        </form>
      </section>
    );
  }

  const totalSubmissions = students.reduce((acc, s) => acc + s.submissionCount, 0);
  const activePassage = passages.find((p) => p.isActive);

  return (
    <section className="space-y-6">
      <div className="bg-[#F5F1FA] border border-[#D4C8E8] rounded-2xl overflow-hidden">
        <div className="grid grid-cols-1 lg:grid-cols-12 items-stretch">
          <div className="lg:col-span-8 p-6 sm:p-7 flex flex-col justify-between gap-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 text-xs text-[#4D406B] mb-1">
                  <span>لوحة تحكم المعلمة</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-semibold text-[#654597]">{currentTeacher.name}</span>
                </div>
                <h2 className="font-editorial text-2xl sm:text-3xl font-bold text-[#261C3D]">
                  متابعة مستوى الطالبات وجودة القراءة
                </h2>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <span
                  className={`inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-2 ${
                    actionPinVerified ? 'text-[#436B5D]' : 'text-[#6C5E8A]'
                  }`}
                >
                  {actionPinVerified ? (
                    <>
                      <Unlock className="w-3.5 h-3.5" />
                      <span>التعديلات مفعّلة</span>
                    </>
                  ) : (
                    <>
                      <Lock className="w-3.5 h-3.5" />
                      <span>تصفح فقط</span>
                    </>
                  )}
                </span>

                <button
                  type="button"
                  onClick={handleLogoutClick}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#D4C8E8] bg-[#EFEAF7] hover:bg-[#E5DDF2] text-xs font-medium text-[#4D406B] transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>تسجيل الخروج</span>
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-[#4D406B]">
              <div>
                <span>الطالبات المسجلات: </span>
                <strong className="font-timer text-[#261C3D]">{students.length}</strong>
              </div>
              <span aria-hidden="true">·</span>
              <div>
                <span>القراءات المستلمة: </span>
                <strong className="font-timer text-[#261C3D]">{totalSubmissions}</strong>
              </div>
              {activePassage && (
                <>
                  <span aria-hidden="true">·</span>
                  <div>
                    <span>النص المعتمد: </span>
                    <strong className="text-[#261C3D]">{activePassage.title}</strong>
                  </div>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#E5DDF2] border border-[#D4C8E8]">
                <button
                  type="button"
                  onClick={() => setActiveTab('students')}
                  className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    activeTab === 'students'
                      ? 'bg-[#F5F1FA] text-[#261C3D] shadow-sm'
                      : 'text-[#4D406B] hover:text-[#261C3D]'
                  }`}
                >
                  <Users className="w-3.5 h-3.5" />
                  <span>سجل الطالبات والتقييم</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('weekly')}
                  className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    activeTab === 'weekly'
                      ? 'bg-[#F5F1FA] text-[#261C3D] shadow-sm'
                      : 'text-[#4D406B] hover:text-[#261C3D]'
                  }`}
                >
                  <BarChart3 className="w-3.5 h-3.5" />
                  <span>التقرير الأسبوعي</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('passages')}
                  className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    activeTab === 'passages'
                      ? 'bg-[#F5F1FA] text-[#261C3D] shadow-sm'
                      : 'text-[#4D406B] hover:text-[#261C3D]'
                  }`}
                >
                  <BookMarked className="w-3.5 h-3.5" />
                  <span>إدارة نصوص القراءة</span>
                </button>
              </div>
            </div>
          </div>

          <div className="lg:col-span-4 hidden lg:block bg-[#E5DDF2] border-r border-[#D4C8E8]">
            <BotanicalImage
              src="/src/assets/images/reading_grove_vignette_1795576724889.jpg"
              alt="غابة هادئة من الأشجار وأزهار الخزامى والفراشات"
              className="w-full h-full object-cover min-h-[180px]"
            />
          </div>
        </div>
      </div>

      {dashboardError && (
        <div
          role="alert"
          className="flex items-start gap-2.5 p-3.5 rounded-xl bg-[#F1DCE3] border border-[#DFC0CA] text-[#7D2943] text-sm"
        >
          <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
          <div className="space-y-1 min-w-0">
            <p className="font-medium">{dashboardError}</p>
            {dashboardErrorDetails && (
              <p
                dir="ltr"
                className="text-xs font-mono text-[#6B1F37] bg-[#EAD0D8] px-2.5 py-1.5 rounded-lg break-words text-left select-all"
              >
                {dashboardErrorDetails}
              </p>
            )}
          </div>
        </div>
      )}

      {statusNotice && (
        <div
          role="status"
          className="flex items-center gap-2.5 p-3.5 rounded-xl bg-[#DCE9E2] border border-[#C3D8CD] text-[#2E5245] text-sm"
        >
          <Check className="w-5 h-5 shrink-0" />
          <span>{statusNotice}</span>
        </div>
      )}

      {activeTab === 'students' ? (
        <div className="space-y-6">
          <form
            onSubmit={handleAddStudent}
            className="bg-[#F5F1FA] border border-[#D4C8E8] rounded-2xl p-5 flex flex-col md:flex-row items-stretch md:items-end gap-4"
          >
            <div className="flex-1">
              <label htmlFor="new-student-name" className="block text-xs font-medium text-[#4D406B] mb-1.5">
                إضافة طالبة جديدة إلى سجل {currentTeacher.name} (تُحفظ تلقائياً في Supabase)
              </label>
              <input
                id="new-student-name"
                type="text"
                value={newStudentName}
                onChange={(e) => setNewStudentName(e.target.value)}
                placeholder="اكتبي اسم الطالبة هنا..."
                className="w-full px-4 py-2.5 rounded-xl bg-[#EFEAF7] border border-[#D4C8E8] text-sm text-[#261C3D] placeholder:text-[#7D6E9B] focus:outline-none focus:ring-2 focus:ring-[#654597]"
              />
            </div>

            <div className="w-full md:w-44">
              <label htmlFor="new-student-level" className="block text-xs font-medium text-[#4D406B] mb-1.5">
                المستوى المبدئي
              </label>
              <select
                id="new-student-level"
                value={newStudentLevel}
                onChange={(e) => setNewStudentLevel(e.target.value as StudentLevel)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#EFEAF7] border border-[#D4C8E8] text-sm text-[#261C3D] focus:outline-none focus:ring-2 focus:ring-[#654597]"
              >
                {LEVELS.map((lvl) => (
                  <option key={lvl} value={lvl}>
                    {lvl}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="submit"
              disabled={addingStudent}
              className="inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-xl bg-[#654597] hover:bg-[#533680] disabled:opacity-60 text-[#F7F4FC] text-sm font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <UserPlus className="w-4 h-4" />
              <span>{addingStudent ? 'جاري الحفظ...' : 'إضافة للسجل'}</span>
            </button>
          </form>

          {loadingData ? (
            <div className="bg-[#F5F1FA] border border-[#D4C8E8] rounded-2xl p-8 text-center text-sm text-[#4D406B]">
              جاري تحميل سجل الطالبات والقراءات من Supabase...
            </div>
          ) : students.length === 0 ? (
            <div className="bg-[#F5F1FA] border border-[#D4C8E8] rounded-2xl p-10 text-center space-y-2">
              <p className="font-editorial text-xl font-bold text-[#261C3D]">
                لا توجد طالبات مسجلات في قائمتكِ بعد
              </p>
              <p className="text-sm text-[#4D406B]">
                ستظهر هنا القراءات المرسلة إليكِ تلقائياً من بوابة القراءة، أو يمكنكِ إضافة أسماء طالباتكِ من الحقل أعلاه.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {students.map((student) => {
                const latest = student.latestSubmission;
                const isExpanded = expandedStudentId === student.id;
                const needsDraft = editingNeeds[student.id] ?? student.needsSummary;

                return (
                  <article
                    key={student.id}
                    className="bg-[#F5F1FA] border border-[#D4C8E8] rounded-2xl p-5 sm:p-6 space-y-4"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-[#E3DAF0]">
                      <div>
                        <h3 className="font-editorial text-2xl font-bold text-[#261C3D]">
                          {student.name}
                        </h3>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-[#4D406B] mt-1">
                          {latest ? (
                            <>
                              <span>آخر قراءة: {formatArabicDate(latest.submittedAt)}</span>
                              <span aria-hidden="true">·</span>
                              <span>
                                الوقت:{' '}
                                <strong className="font-timer text-[#261C3D]">
                                  {formatSeconds(latest.durationSeconds)}
                                </strong>
                              </span>
                              <span aria-hidden="true">·</span>
                              <span>
                                الدقة:{' '}
                                <strong className="font-timer text-[#261C3D]">
                                  {latest.accuracyPercent}%
                                </strong>
                              </span>
                              <span aria-hidden="true">·</span>
                              <span>
                                الأخطاء:{' '}
                                <strong className="font-timer text-[#261C3D]">
                                  {latest.errorCount}
                                </strong>
                              </span>
                            </>
                          ) : (
                            <span>لم ترسل قراءة بعد</span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-3">
                        <div className="flex items-center gap-2">
                          <label
                            htmlFor={`level-${student.id}`}
                            className="text-xs font-medium text-[#4D406B] whitespace-nowrap"
                          >
                            المستوى:
                          </label>
                          <select
                            id={`level-${student.id}`}
                            value={student.level}
                            onChange={(e) =>
                              updateStudent(
                                student.id,
                                { level: e.target.value as StudentLevel },
                                `تم تحديث مستوى ${student.name} إلى ${e.target.value}.`,
                              )
                            }
                            className="px-3 py-1.5 rounded-xl bg-[#EFEAF7] border border-[#D4C8E8] text-sm font-medium text-[#261C3D] focus:outline-none focus:ring-2 focus:ring-[#654597]"
                          >
                            {LEVELS.map((lvl) => (
                              <option key={lvl} value={lvl}>
                                {lvl}
                              </option>
                            ))}
                          </select>
                        </div>

                        {confirmDeleteStudentId === student.id ? (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleDeleteStudent(student.id)}
                              className="px-3 py-1.5 rounded-lg bg-[#9B3B58] text-[#FBF6F8] text-xs font-medium cursor-pointer whitespace-nowrap"
                            >
                              تأكيد الحذف
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteStudentId(null)}
                              className="px-3 py-1.5 rounded-lg bg-[#E5DDF2] text-[#4D406B] text-xs cursor-pointer whitespace-nowrap"
                            >
                              إلغاء
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteStudentId(student.id)}
                            aria-label={`حذف ${student.name}`}
                            className="p-2 rounded-lg text-[#6C5E8A] hover:text-[#9B3B58] hover:bg-[#F1DCE3] transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                      <div className="lg:col-span-6 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <label
                            htmlFor={`needs-${student.id}`}
                            className="text-xs font-semibold text-[#261C3D]"
                          >
                            تقييم الطالبة وماذا تحتاج
                          </label>
                          {latest?.suggestedLevel && (
                            <span className="text-xs text-[#6C5E8A]">
                              المستوى المقترح من الذكاء الاصطناعي: {latest.suggestedLevel}
                            </span>
                          )}
                        </div>
                        <div className="flex flex-col sm:flex-row gap-2">
                          <textarea
                            id={`needs-${student.id}`}
                            rows={2}
                            value={needsDraft}
                            onChange={(e) =>
                              setEditingNeeds((prev) => ({ ...prev, [student.id]: e.target.value }))
                            }
                            placeholder="يظهر هنا تقييم الذكاء الاصطناعي وما تحتاج إليه الطالبة، ويمكنكِ تعديله..."
                            className="flex-1 px-3.5 py-2 rounded-xl bg-[#EFEAF7] border border-[#D4C8E8] text-sm text-[#261C3D] placeholder:text-[#7D6E9B] focus:outline-none focus:ring-2 focus:ring-[#654597]"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              updateStudent(
                                student.id,
                                { needsSummary: needsDraft },
                                `تم حفظ تقييم ${student.name}.`,
                              )
                            }
                            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-[#E5DDF2] hover:bg-[#D8CBEB] border border-[#CBBCE2] text-[#261C3D] text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 self-start sm:self-stretch"
                          >
                            <Save className="w-3.5 h-3.5" />
                            <span>حفظ التقييم</span>
                          </button>
                        </div>
                      </div>

                      <div className="lg:col-span-6 space-y-2">
                        <div className="text-xs font-semibold text-[#261C3D]">
                          الكلمات التي تحتاج إلى تركيز
                        </div>
                        <div className="p-3 rounded-xl bg-[#EFEAF7] border border-[#D4C8E8] space-y-2.5">
                          {student.focusWords.length === 0 ? (
                            <p className="text-xs text-[#6C5E8A]">لا توجد كلمات مرصودة للتركيز عليها حالياً.</p>
                          ) : (
                            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                              {student.focusWords.map((word) => (
                                <span
                                  key={word}
                                  className="inline-flex items-center gap-1.5 text-base font-editorial font-bold text-[#654597] border-b border-[#CBBCE2] pb-0.5"
                                >
                                  <span>{word}</span>
                                  <button
                                    type="button"
                                    onClick={() => handleRemoveFocusWord(student, word)}
                                    aria-label={`إزالة كلمة ${word}`}
                                    className="text-[#7D6E9B] hover:text-[#9B3B58] cursor-pointer"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                  </button>
                                </span>
                              ))}
                            </div>
                          )}

                          <div className="flex items-center gap-2 pt-1">
                            <input
                              type="text"
                              value={newWordInputs[student.id] ?? ''}
                              onChange={(e) =>
                                setNewWordInputs((prev) => ({
                                  ...prev,
                                  [student.id]: e.target.value,
                                }))
                              }
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  handleAddFocusWord(student);
                                }
                              }}
                              placeholder="أضيفي كلمة للتركيز..."
                              className="flex-1 px-3 py-1.5 rounded-lg bg-[#F5F1FA] border border-[#D4C8E8] text-xs text-[#261C3D] placeholder:text-[#7D6E9B] focus:outline-none focus:ring-2 focus:ring-[#654597]"
                            />
                            <button
                              type="button"
                              onClick={() => handleAddFocusWord(student)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#654597] hover:bg-[#533680] text-[#F7F4FC] text-xs font-medium cursor-pointer whitespace-nowrap shrink-0"
                            >
                              <Plus className="w-3.5 h-3.5" />
                              <span>إضافة</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="pt-2 border-t border-[#E3DAF0] flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-3">
                        <button
                          type="button"
                          disabled={analyzingStudentId === student.id}
                          onClick={() => handleGeneratePedagogicalAdvice(student)}
                          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#654597] hover:bg-[#533680] disabled:opacity-60 text-[#F7F4FC] text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                          <span>
                            {analyzingStudentId === student.id
                              ? 'جاري تحليل التسجيل وتوليد النصائح...'
                              : student.pedagogicalReport
                                ? 'تحديث التحليل والنصائح التربوية (Gemini)'
                                : 'تحليل التسجيل وتقديم نصائح تربوية (Gemini)'}
                          </span>
                        </button>

                        {latest?.hasAudioRecording && !audioUrls[latest.id] && (
                          <button
                            type="button"
                            disabled={loadingAudioId === latest.id}
                            onClick={() => handleLoadStudentAudio(latest.id)}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#CBBCE2] bg-[#EFEAF7] hover:bg-[#E5DDF2] text-[#261C3D] text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
                          >
                            <Volume2 className="w-3.5 h-3.5" />
                            <span>
                              {loadingAudioId === latest.id
                                ? 'جاري تحميل الصوت...'
                                : 'الاستماع لتسجيل الطالبة'}
                            </span>
                          </button>
                        )}
                      </div>

                      {latest && (
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedStudentId(isExpanded ? null : student.id)
                          }
                          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#654597] hover:text-[#4D3078] cursor-pointer"
                        >
                          {isExpanded ? (
                            <>
                              <ChevronUp className="w-4 h-4" />
                              <span>إخفاء تفاصيل الأخطاء والنص المسموع</span>
                            </>
                          ) : (
                            <>
                              <ChevronDown className="w-4 h-4" />
                              <span>عرض تفاصيل الأخطاء القرائية والنص المسموع</span>
                            </>
                          )}
                        </button>
                      )}
                    </div>

                    {latest && audioUrls[latest.id] && (
                      <div className="p-3 rounded-xl bg-[#EFEAF7] border border-[#DFD5EE] flex flex-col sm:flex-row sm:items-center gap-3">
                        <span className="text-xs font-medium text-[#4D406B] whitespace-nowrap">
                          تسجيل قراءة الطالبة:
                        </span>
                        <audio controls src={audioUrls[latest.id]} className="w-full h-9" />
                      </div>
                    )}

                    {student.pedagogicalReport && (
                      <div className="p-4 sm:p-5 rounded-xl bg-[#E8EFEA] border border-[#C7D8CD] space-y-3.5 text-sm">
                        <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#C7D8CD]">
                          <div>
                            <h4 className="font-semibold text-[#233D33]">
                              التحليل التربوي المخصص عبر Gemini
                            </h4>
                            <div className="flex flex-wrap items-center gap-2 text-xs text-[#436B5D] mt-0.5">
                              <span>
                                {student.pedagogicalReport.analyzedAudioIncluded
                                  ? 'شمل التحليل التسجيل الصوتي وسجل الأخطاء'
                                  : 'تحليل مبني على سجل الأخطاء الشائعة'}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span>
                                مستوى مقترح: {student.pedagogicalReport.recommendedLevel}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span>{formatArabicDate(student.pedagogicalReport.generatedAt)}</span>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => handleApplyAdviceToRecord(student)}
                            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#436B5D] hover:bg-[#36584C] text-[#F5F9F7] text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
                          >
                            <Check className="w-3.5 h-3.5" />
                            <span>اعتماد النصيحة في التقييم</span>
                          </button>
                        </div>

                        <div className="space-y-1">
                          <div className="text-xs font-semibold text-[#2E5245]">
                            النصائح التربوية المخصصة للمعلمة:
                          </div>
                          <p className="text-[#1F332B] leading-relaxed">
                            {student.pedagogicalReport.pedagogicalAdvice}
                          </p>
                        </div>

                        {student.pedagogicalReport.voiceObservations && (
                          <div className="space-y-1">
                            <div className="text-xs font-semibold text-[#2E5245]">
                              ملاحظات الأداء الصوتي والطلاقة:
                            </div>
                            <p className="text-[#2D4A3F] leading-relaxed">
                              {student.pedagogicalReport.voiceObservations}
                            </p>
                          </div>
                        )}

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
                          {student.pedagogicalReport.commonErrorPatterns.length > 0 && (
                            <div>
                              <div className="text-xs font-semibold text-[#2E5245] mb-1.5">
                                الأخطاء الشائعة المرصودة:
                              </div>
                              <ul className="list-disc list-inside space-y-1 text-xs text-[#2D4A3F]">
                                {student.pedagogicalReport.commonErrorPatterns.map((item, idx) => (
                                  <li key={idx}>{item}</li>
                                ))}
                              </ul>
                            </div>
                          )}

                          {student.pedagogicalReport.practiceExercises.length > 0 && (
                            <div>
                              <div className="text-xs font-semibold text-[#2E5245] mb-1.5">
                                تمارين علاجية مقترحة:
                              </div>
                              <ul className="list-disc list-inside space-y-1 text-xs text-[#2D4A3F]">
                                {student.pedagogicalReport.practiceExercises.map((ex, idx) => (
                                  <li key={idx}>{ex}</li>
                                ))}
                              </ul>
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {latest && isExpanded && (
                      <div className="p-4 rounded-xl bg-[#EFEAF7] border border-[#DFD5EE] space-y-3 text-sm">
                        <div>
                          <div className="text-xs font-medium text-[#4D406B] mb-1">
                            ملخص تقييم الذكاء الاصطناعي:
                          </div>
                          <p className="text-[#261C3D] leading-relaxed">{latest.aiAssessment}</p>
                        </div>

                        <div>
                          <div className="text-xs font-medium text-[#4D406B] mb-1">
                            ما نطقته الطالبة ({latest.passageTitle}):
                          </div>
                          <p className="font-editorial text-lg text-[#261C3D] leading-loose">
                            {latest.transcribedText}
                          </p>
                        </div>

                        {latest.errors.length > 0 && (
                          <div>
                            <div className="text-xs font-medium text-[#4D406B] mb-1.5">
                              الكلمات التي أخطأت فيها ({latest.errors.length}):
                            </div>
                            <div className="divide-y divide-[#DFD5EE]">
                              {latest.errors.map((err, i) => (
                                <div key={i} className="py-2 flex flex-wrap items-center gap-2 text-xs">
                                  <span className="font-editorial text-base font-bold text-[#261C3D]">
                                    {err.expectedWord}
                                  </span>
                                  <span className="text-[#6C5E8A]">← نطقت:</span>
                                  <span className="font-editorial text-base text-[#9B3B58]">
                                    {err.spokenWord}
                                  </span>
                                  {err.note && <span className="text-[#4D406B]">· {err.note}</span>}
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      ) : activeTab === 'weekly' ? (
        <WeeklyProgressReport token={token} students={students} submissions={submissions} />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 space-y-4">
            <h3 className="font-editorial text-xl font-bold text-[#261C3D]">
              نصوص القراءة المتاحة للطالبات
            </h3>
            {passages.map((passage) => (
              <div
                key={passage.id}
                className="bg-[#F5F1FA] border border-[#D4C8E8] rounded-2xl p-5 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h4 className="font-editorial text-xl font-bold text-[#261C3D]">
                      {passage.title}
                    </h4>
                    <div className="flex items-center gap-2 text-xs text-[#4D406B] mt-0.5">
                      <span>المستوى: {passage.level}</span>
                      <span aria-hidden="true">·</span>
                      <span>{passage.wordCount} كلمة</span>
                      {passage.isActive && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-semibold text-[#436B5D]">النص المعتمد حالياً</span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {!passage.isActive && (
                      <button
                        type="button"
                        onClick={() => handleActivatePassage(passage.id)}
                        className="px-3.5 py-1.5 rounded-xl bg-[#436B5D] hover:bg-[#36584C] text-[#F5F9F7] text-xs font-medium cursor-pointer whitespace-nowrap"
                      >
                        اعتماد هذا النص
                      </button>
                    )}
                    {passages.length > 1 && (
                      <button
                        type="button"
                        onClick={() => handleDeletePassage(passage.id)}
                        aria-label={`حذف نص ${passage.title}`}
                        className="p-2 rounded-lg text-[#6C5E8A] hover:text-[#9B3B58] hover:bg-[#F1DCE3] cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>

                <p className="font-editorial text-lg leading-loose text-[#261C3D] bg-[#EFEAF7] p-4 rounded-xl border border-[#DFD5EE]">
                  {passage.text}
                </p>
              </div>
            ))}
          </div>

          <div className="lg:col-span-5">
            <form
              onSubmit={handleAddPassage}
              className="bg-[#F5F1FA] border border-[#D4C8E8] rounded-2xl p-5 space-y-4"
            >
              <h3 className="font-editorial text-xl font-bold text-[#261C3D]">
                إضافة نص قراءة جديد
              </h3>
              <div>
                <label htmlFor="passage-title" className="block text-xs font-medium text-[#4D406B] mb-1.5">
                  عنوان النص
                </label>
                <input
                  id="passage-title"
                  type="text"
                  value={newPassageTitle}
                  onChange={(e) => setNewPassageTitle(e.target.value)}
                  placeholder="مثال: رحلةُ القلمِ المبدع"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#EFEAF7] border border-[#D4C8E8] text-sm text-[#261C3D] focus:outline-none focus:ring-2 focus:ring-[#654597]"
                />
              </div>

              <div>
                <label htmlFor="passage-level" className="block text-xs font-medium text-[#4D406B] mb-1.5">
                  المستوى المناسب
                </label>
                <select
                  id="passage-level"
                  value={newPassageLevel}
                  onChange={(e) => setNewPassageLevel(e.target.value as StudentLevel)}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#EFEAF7] border border-[#D4C8E8] text-sm text-[#261C3D] focus:outline-none focus:ring-2 focus:ring-[#654597]"
                >
                  {LEVELS.map((lvl) => (
                    <option key={lvl} value={lvl}>
                      {lvl}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="passage-text" className="block text-xs font-medium text-[#4D406B] mb-1.5">
                  نص القراءة
                </label>
                <textarea
                  id="passage-text"
                  rows={6}
                  value={newPassageText}
                  onChange={(e) => setNewPassageText(e.target.value)}
                  placeholder="اكتبي النص العربي المطلوب قراءته من الطالبات..."
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#EFEAF7] border border-[#D4C8E8] font-editorial text-lg leading-loose text-[#261C3D] focus:outline-none focus:ring-2 focus:ring-[#654597]"
                />
              </div>

              <button
                type="submit"
                disabled={addingPassage}
                className="w-full py-2.5 px-5 rounded-xl bg-[#654597] hover:bg-[#533680] disabled:opacity-60 text-[#F7F4FC] text-sm font-medium transition-colors cursor-pointer"
              >
                {addingPassage ? 'جاري الإضافة...' : 'إضافة النص واعتماده'}
              </button>
            </form>
          </div>
        </div>
      )}

      {actionModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="action-pin-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#261C3D]/45 backdrop-blur-sm"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeActionPinModal();
          }}
        >
          <div className="w-full max-w-md bg-[#F5F1FA] border border-[#D4C8E8] rounded-2xl p-6 sm:p-7 shadow-[0_20px_50px_-12px_rgba(38,28,61,0.3)] space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-xl bg-[#E5DDF2] text-[#654597] flex items-center justify-center shrink-0">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div>
                  <h3
                    id="action-pin-modal-title"
                    className="font-editorial text-xl font-bold text-[#261C3D]"
                  >
                    تأكيد رمز التحكم الداخلي
                  </h3>
                  <p className="text-xs text-[#4D406B] mt-0.5">
                    {pendingActionLabel ? `الإجراء المطلوب: ${pendingActionLabel}` : 'إجراء تعديلي محمي'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="إغلاق نافذة التأكيد"
                onClick={closeActionPinModal}
                disabled={verifyingActionPin}
                className="p-1.5 rounded-lg text-[#6C5E8A] hover:text-[#261C3D] hover:bg-[#E5DDF2] cursor-pointer disabled:opacity-50"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-sm text-[#4D406B] leading-relaxed">
              أدخلي رمز التحكم السري المكون من 6 أرقام لتنفيذ هذا التعديل. بعد التحقق، سيظل التعديل متاحاً طوال هذه الجلسة دون طلب الرمز مجدداً.
            </p>

            <form onSubmit={handleVerifyActionPin} className="space-y-4">
              <div>
                <label
                  htmlFor="teacher-action-pin"
                  className="block text-xs font-medium text-[#261C3D] mb-2"
                >
                  رمز التحكم (6 أرقام)
                </label>
                <input
                  ref={actionPinInputRef}
                  id="teacher-action-pin"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={6}
                  disabled={verifyingActionPin}
                  value={actionPinInput}
                  onChange={(e) => {
                    const ascii = e.target.value
                      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
                      .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
                    setActionPinInput(ascii.replace(/\D/g, '').slice(0, 6));
                    if (actionPinError) setActionPinError('');
                  }}
                  placeholder="••••••"
                  className="w-full px-4 py-3 rounded-xl bg-[#EFEAF7] border border-[#CBBCE2] text-[#261C3D] text-center text-xl font-timer tracking-[0.45em] placeholder:tracking-[0.25em] focus:outline-none focus:ring-2 focus:ring-[#654597] disabled:opacity-60"
                />
              </div>

              {actionPinError && (
                <div
                  role="alert"
                  className="flex items-center gap-2 p-3 rounded-xl bg-[#F1DCE3] border border-[#DFC0CA] text-[#7D2943] text-sm"
                >
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{actionPinError}</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-3 pt-1">
                <button
                  type="button"
                  onClick={closeActionPinModal}
                  disabled={verifyingActionPin}
                  className="px-4 py-2.5 rounded-xl border border-[#D4C8E8] bg-[#EFEAF7] hover:bg-[#E5DDF2] text-sm font-medium text-[#4D406B] transition-colors cursor-pointer disabled:opacity-50"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={verifyingActionPin || actionPinInput.length !== 6}
                  className="px-5 py-2.5 rounded-xl bg-[#654597] hover:bg-[#533680] disabled:opacity-55 text-sm font-medium text-[#F7F4FC] transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
                >
                  {verifyingActionPin ? 'جاري التحقق...' : 'تأكيد وتنفيذ التعديل'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
};
