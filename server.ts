import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import { GoogleGenAI } from '@google/genai';
import { createServer as createViteServer } from 'vite';
import type {
  PedagogicalAdviceReport,
  ReadingAnalysisResult,
  ReadingErrorItem,
  StudentLevel,
  TeacherInfo,
  WeeklyClassSummary,
} from './src/types.ts';
import {
  activateText,
  countWords,
  createTeacherStudent,
  createText,
  deleteTeacherStudent,
  deleteText,
  findOrCreateStudentForSubmission,
  getStudentRecordById,
  getSupabaseConfigStatus,
  getTeacherReadingAudio,
  getTeacherStudentDetailForAdvice,
  listPublicTeachers,
  listTeacherStudentsWithReadings,
  listTexts,
  saveReadingSubmission,
  searchPublicStudents,
  updateTeacherStudent,
  verifyTeacherAccessCode,
  verifyTeacherActionPin,
} from './supabaseStore.ts';

dotenv.config();

const PORT = 3000;
const VALID_LEVELS: StudentLevel[] = ['مبتدئة', 'متوسطة', 'متقدمة', 'متميزة'];

const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 3;
const LOCKOUT_DURATION_MS = 10 * 60 * 1000;
const LOCKOUT_MESSAGE = 'تم إيقاف المحاولة مؤقتاً حفاظاً على أمان البيانات';

interface TeacherSession {
  teacher: TeacherInfo;
  expiresAt: number;
  actionPinVerified: boolean;
}

function normalizeDigits(val: string): string {
  return val
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

interface LockoutState {
  failedAttempts: number;
  lockedUntil: number;
}

interface AuthenticatedTeacherRequest extends Request {
  teacherSession?: TeacherSession;
  authToken?: string;
}

const activeTeacherSessions = new Map<string, TeacherSession>();
const loginLockouts = new Map<string, LockoutState>();

function getCallerKey(req: Request): string {
  const ip = (req.ip || req.socket.remoteAddress || 'unknown').trim();
  return ip || 'unknown';
}

function getLockStatus(callerKey: string): {
  locked: boolean;
  failedAttempts: number;
  remainingAttempts: number;
  lockedUntil: number;
  retryAfterSeconds: number;
} {
  const state = loginLockouts.get(callerKey);
  const now = Date.now();
  if (!state) {
    return {
      locked: false,
      failedAttempts: 0,
      remainingAttempts: MAX_LOGIN_ATTEMPTS,
      lockedUntil: 0,
      retryAfterSeconds: 0,
    };
  }
  if (state.lockedUntil > now) {
    return {
      locked: true,
      failedAttempts: state.failedAttempts,
      remainingAttempts: 0,
      lockedUntil: state.lockedUntil,
      retryAfterSeconds: Math.max(1, Math.ceil((state.lockedUntil - now) / 1000)),
    };
  }
  if (state.lockedUntil > 0 && state.lockedUntil <= now) {
    loginLockouts.delete(callerKey);
    return {
      locked: false,
      failedAttempts: 0,
      remainingAttempts: MAX_LOGIN_ATTEMPTS,
      lockedUntil: 0,
      retryAfterSeconds: 0,
    };
  }
  return {
    locked: false,
    failedAttempts: state.failedAttempts,
    remainingAttempts: Math.max(0, MAX_LOGIN_ATTEMPTS - state.failedAttempts),
    lockedUntil: 0,
    retryAfterSeconds: 0,
  };
}

function recordFailedLoginAttempt(callerKey: string): ReturnType<typeof getLockStatus> {
  const current = loginLockouts.get(callerKey);
  const now = Date.now();
  const isExpiredLock = Boolean(current && current.lockedUntil > 0 && current.lockedUntil <= now);
  const baseAttempts = !current || isExpiredLock ? 0 : current.failedAttempts;
  const nextAttempts = baseAttempts + 1;

  if (nextAttempts >= MAX_LOGIN_ATTEMPTS) {
    loginLockouts.set(callerKey, {
      failedAttempts: nextAttempts,
      lockedUntil: now + LOCKOUT_DURATION_MS,
    });
  } else {
    loginLockouts.set(callerKey, {
      failedAttempts: nextAttempts,
      lockedUntil: 0,
    });
  }
  return getLockStatus(callerKey);
}

function clearLoginAttempts(callerKey: string): void {
  loginLockouts.delete(callerKey);
}

function createTeacherToken(teacher: TeacherInfo): string {
  const token = crypto.randomBytes(32).toString('hex');
  activeTeacherSessions.set(token, {
    teacher,
    expiresAt: Date.now() + TOKEN_TTL_MS,
    actionPinVerified: false,
  });
  return token;
}

function requireTeacherAuth(
  req: AuthenticatedTeacherRequest,
  res: Response,
  next: NextFunction,
): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'يرجى تسجيل الدخول برمز المعلمة أولاً.' });
    return;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  const session = activeTeacherSessions.get(token);
  if (!session || session.expiresAt < Date.now()) {
    activeTeacherSessions.delete(token);
    res.status(401).json({ error: 'انتهت صلاحية جلسة المعلمة، يرجى إدخال الرمز مجدداً.' });
    return;
  }
  req.teacherSession = session;
  req.authToken = token;
  next();
}

function requireActionPinVerified(
  req: AuthenticatedTeacherRequest,
  res: Response,
  next: NextFunction,
): void {
  if (!req.teacherSession?.actionPinVerified) {
    res.status(403).json({
      error: 'هذا الإجراء محمي برمز التحكم الداخلي (6 أرقام).',
      actionPinRequired: true,
    });
    return;
  }
  next();
}

function ensureSupabaseReady(res: Response): boolean {
  const status = getSupabaseConfigStatus();
  if (!status.configured) {
    res.status(503).json({
      error:
        status.message ||
        'لم يتم ضبط اتصال Supabase بعد. يرجى إضافة SUPABASE_URL و SUPABASE_SERVICE_ROLE_KEY في الإعدادات.',
      supabaseConfigured: false,
    });
    return false;
  }
  return true;
}

let cachedAi: GoogleGenAI | null = null;
let cachedAiKey = '';
let cachedAudioAi: GoogleGenAI | null = null;
let cachedAudioAiKey = '';

function readGeminiApiKey(): string {
  const apiKey = (process.env.GEMINI_API_KEY || process.env.VITE_GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY_MISSING');
  }
  return apiKey;
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = readGeminiApiKey();
  if (!cachedAi || cachedAiKey !== apiKey) {
    cachedAi = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedAiKey = apiKey;
  }
  return cachedAi;
}

// Audio transcription requires v1beta (@google/genai >= 3.0.0 defaults to v1).
function getAudioGeminiClient(): GoogleGenAI {
  const apiKey = readGeminiApiKey();
  if (!cachedAudioAi || cachedAudioAiKey !== apiKey) {
    cachedAudioAi = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedAudioAiKey = apiKey;
  }
  return cachedAudioAi;
}

function extractErrorDetails(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  try {
    return typeof err === 'string' ? err : JSON.stringify(err);
  } catch {
    return String(err);
  }
}

function cleanBase64Audio(raw: string): string {
  const trimmed = raw.trim();
  const commaIdx = trimmed.indexOf(',');
  const withoutPrefix =
    trimmed.toLowerCase().startsWith('data:') && commaIdx !== -1
      ? trimmed.slice(commaIdx + 1)
      : trimmed;
  return withoutPrefix.replace(/\s+/g, '').trim();
}

function normalizeAudioMimeType(raw: string): string {
  let clean = raw.split(';')[0].trim().toLowerCase();
  if (clean === 'video/webm') clean = 'audio/webm';
  if (clean === 'audio/x-wav' || clean === 'audio/wave') clean = 'audio/wav';
  if (clean === 'audio/x-m4a' || clean === 'audio/m4a') clean = 'audio/mp4';
  if (clean === 'audio/mp3') clean = 'audio/mpeg';
  return clean;
}

async function runStructuredJsonWithFallback(
  ai: GoogleGenAI,
  input: string | Array<{ type: 'audio'; mime_type: string; data: string } | { type: 'text'; text: string }>,
  schema: Record<string, unknown>,
  thinkingLevel: 'minimal' | 'low' | 'medium' = 'low',
): Promise<string> {
  const candidates: Array<{ model: string; level: 'minimal' | 'low' | 'medium' }> = [
    { model: 'gemini-helium', level: thinkingLevel },
    { model: 'gemini-3.5-flash-lite', level: 'minimal' },
  ];
  let lastErr: unknown = null;
  for (const candidate of candidates) {
    try {
      const interaction = await ai.interactions.create({
        model: candidate.model,
        input,
        generation_config: { thinking_level: candidate.level },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema,
        },
        store: false,
      });
      const text = (interaction.output_text ?? '').trim();
      if (text) return text;
    } catch (err: unknown) {
      lastErr = err;
      console.warn(`Structured JSON model ${candidate.model} failed, trying fallback:`, err);
    }
  }
  throw lastErr ?? new Error('لم يُرجع نموذج الذكاء الاصطناعي نتيجة صالحة.');
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use((_req, res, next) => {
    res.setHeader('Permissions-Policy', 'microphone=*');
    next();
  });
  app.use(express.json({ limit: '20mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, supabaseConfigured: getSupabaseConfigStatus().configured });
  });

  app.get('/api/supabase/status', (_req, res) => {
    res.json(getSupabaseConfigStatus());
  });

  app.get('/api/passages/active', async (_req, res) => {
    const status = getSupabaseConfigStatus();
    if (!status.configured) {
      res.status(503).json({
        error: status.message,
        supabaseConfigured: false,
        activePassage: null,
        passages: [],
        teachers: [],
      });
      return;
    }

    try {
      const [passages, teachers] = await Promise.all([listTexts(), listPublicTeachers()]);
      const activePassage = passages.find((p) => p.isActive) ?? passages[0] ?? null;
      res.json({
        supabaseConfigured: true,
        activePassage,
        passages,
        teachers,
      });
    } catch (err: unknown) {
      console.error('Failed to load active texts/teachers from Supabase:', err);
      res.status(500).json({
        error: 'تعذر جلب نصوص القراءة من قاعدة البيانات Supabase. تأكدي من صحة الإعدادات ووجود الجداول.',
        supabaseConfigured: true,
      });
    }
  });

  app.get('/api/students/search', async (req, res) => {
    const status = getSupabaseConfigStatus();
    if (!status.configured) {
      res.status(503).json({
        error: status.message,
        supabaseConfigured: false,
        students: [],
      });
      return;
    }

    const rawQuery = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
    if (!rawQuery) {
      res.json({ supabaseConfigured: true, students: [] });
      return;
    }

    try {
      const students = await searchPublicStudents(rawQuery, 12);
      res.json({ supabaseConfigured: true, students });
    } catch (err: unknown) {
      console.error('Failed to search students from Supabase:', err);
      res.status(500).json({
        error: 'تعذر البحث في قائمة الطالبات حالياً، يرجى المحاولة مرة أخرى.',
        supabaseConfigured: true,
        students: [],
      });
    }
  });

  app.post('/api/reading/analyze', async (req, res) => {
    try {
      const passageId = typeof req.body?.passageId === 'string' ? req.body.passageId : '';
      const passageText = typeof req.body?.passageText === 'string' ? req.body.passageText.trim() : '';
      const rawMimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType : 'audio/webm';
      const rawAudioBase64 = typeof req.body?.audioBase64 === 'string' ? req.body.audioBase64 : '';
      const durationSeconds = Number(req.body?.durationSeconds) || 0;

      if (!passageText || !rawAudioBase64) {
        res.status(400).json({ error: 'البيانات الصوتية أو نص القراءة غير مكتمل.' });
        return;
      }

      const audioBase64 = cleanBase64Audio(rawAudioBase64);
      const cleanMimeType = normalizeAudioMimeType(rawMimeType);

      if (!audioBase64) {
        res.status(400).json({ error: 'بيانات الصوت المسجلة فارغة، يرجى إعادة التسجيل.' });
        return;
      }

      if (!cleanMimeType.startsWith('audio/')) {
        res.status(400).json({
          error: 'صيغة الملف الصوتي غير مدعومة.',
          details: `Received mimeType: ${rawMimeType}`,
        });
        return;
      }

      const ai = getGeminiClient();
      const audioAi = getAudioGeminiClient();
      const transcribePrompt =
        'استمع بدقة لقراءة الطالبة باللغة العربية واكتب الكلام المنطوق حرفياً كما سمعته دون تصحيح للأخطاء أو استكمال للكلمات المحذوفة. إذا كان التسجيل صامتاً أو غير مفهوم، أعد كلمة: صامت.';

      let transcribedText = '';
      const audioInput: Array<{ type: 'audio'; mime_type: string; data: string } | { type: 'text'; text: string }> = [
        {
          type: 'audio',
          mime_type: cleanMimeType,
          data: audioBase64,
        },
        {
          type: 'text',
          text: transcribePrompt,
        },
      ];

      let lastTranscribeErr: unknown = null;
      const transcribeAttempts: Array<{ client: GoogleGenAI; model: string; level?: 'low' | 'minimal' }> = [
        { client: audioAi, model: 'gemini-3.5-transcribe' },
        { client: ai, model: 'gemini-helium', level: 'low' },
        { client: ai, model: 'gemini-3.5-flash-lite', level: 'minimal' },
      ];
      for (const attempt of transcribeAttempts) {
        try {
          const interaction = await attempt.client.interactions.create({
            model: attempt.model,
            input: audioInput,
            ...(attempt.level ? { generation_config: { thinking_level: attempt.level } } : {}),
            store: false,
          });
          transcribedText = (interaction.output_text ?? '').trim();
          if (transcribedText) break;
        } catch (err: unknown) {
          lastTranscribeErr = err;
          console.warn(`Transcription attempt with ${attempt.model} failed:`, err);
        }
      }

      if (!transcribedText && lastTranscribeErr) {
        throw lastTranscribeErr;
      }

      if (!transcribedText || transcribedText === 'صامت' || transcribedText.length < 2) {
        res.status(422).json({
          error: 'لم نتمكن من سماع قراءة واضحة في التسجيل، تأكدي من الميكروفون واقرئي بصوت واضح ثم أعيدي المحاولة.',
        });
        return;
      }

      const safeDuration = Math.max(1, Math.round(durationSeconds));
      const evaluationPrompt = [
        'أنتِ مساعدة تربوية متخصصة في تقييم جودة القراءة الجهرية باللغة العربية للطالبات.',
        'قارني بين النص الأصلي المطلوب قراءته وبين النص الذي نطقته الطالبة بالفعل.',
        'راعي اختلاف التشكيل أو الهمزات البسيطة التي لا تغيّر النطق، لكن سجّلي أي كلمة حذفتها الطالبة أو أضافتها أو بدّلتها أو أخطأت في نطقها.',
        `النص الأصلي (${countWords(passageText)} كلمة):`,
        passageText,
        '',
        'النص المنطوق من الطالبة:',
        transcribedText,
        '',
        `المدة الزمنية النشطة للقراءة: ${safeDuration} ثانية.`,
        `معرف النص: ${passageId}`,
        'أعيدي تقييماً دقيقاً باللغة العربية الفصحى الميسرة والمشجعة للطالبة والمفيدة لمعلمتها.',
      ].join('\n');

      const evaluationSchema: Record<string, unknown> = {
        type: 'object',
        properties: {
          accuracyPercent: {
            type: 'integer',
            description: 'نسبة دقة القراءة من 0 إلى 100',
          },
          wordsPerMinute: {
            type: 'integer',
            description: 'سرعة القراءة المقدرة (كلمة في الدقيقة)',
          },
          errors: {
            type: 'array',
            description: 'قائمة الأخطاء القرائية المرصودة بدقة',
            items: {
              type: 'object',
              properties: {
                expectedWord: {
                  type: 'string',
                  description: 'الكلمة الصحيحة في النص الأصلي (أو "-" في حال الإضافة)',
                },
                spokenWord: {
                  type: 'string',
                  description: 'الكلمة التي نطقتها الطالبة (أو "محذوفة" في حال الحذف)',
                },
                type: {
                  type: 'string',
                  description: 'أحد القيم: omission, substitution, addition, pronunciation',
                },
                note: {
                  type: 'string',
                  description: 'توضيح تربوي مختصر للخطأ بالعربية',
                },
              },
              required: ['expectedWord', 'spokenWord', 'type', 'note'],
            },
          },
          focusWords: {
            type: 'array',
            description: 'الكلمات التي تحتاج الطالبة إلى التركيز والتدرب عليها',
            items: { type: 'string' },
          },
          aiAssessment: {
            type: 'string',
            description: 'تقييم تربوي موجز ومشجع لأداء الطالبة في هذه القراءة (جملتان إلى ثلاث)',
          },
          aiNeeds: {
            type: 'string',
            description: 'تحديد واضح لما تحتاج إليه الطالبة لتحسين جودة قراءتها',
          },
          suggestedLevel: {
            type: 'string',
            description: 'المستوى المقترح من القائمة فقط: مبتدئة، متوسطة، متقدمة، متميزة',
          },
        },
        required: [
          'accuracyPercent',
          'wordsPerMinute',
          'errors',
          'focusWords',
          'aiAssessment',
          'aiNeeds',
          'suggestedLevel',
        ],
      };

      const rawJson = await runStructuredJsonWithFallback(ai, evaluationPrompt, evaluationSchema, 'low');
      const parsed = JSON.parse(rawJson) as Partial<ReadingAnalysisResult>;

      const validErrors: ReadingErrorItem[] = Array.isArray(parsed.errors)
        ? parsed.errors.map((err) => ({
            expectedWord: String(err?.expectedWord ?? ''),
            spokenWord: String(err?.spokenWord ?? ''),
            type:
              err?.type === 'omission' ||
              err?.type === 'substitution' ||
              err?.type === 'addition' ||
              err?.type === 'pronunciation'
                ? err.type
                : 'pronunciation',
            note: String(err?.note ?? ''),
          }))
        : [];

      const spokenWordsCount = countWords(transcribedText);
      const computedWpm = Math.max(1, Math.round((spokenWordsCount / safeDuration) * 60));
      const suggestedLevel: StudentLevel = VALID_LEVELS.includes(parsed.suggestedLevel as StudentLevel)
        ? (parsed.suggestedLevel as StudentLevel)
        : 'متوسطة';

      const focusWords = Array.isArray(parsed.focusWords)
        ? Array.from(new Set(parsed.focusWords.map((w) => String(w).trim()).filter(Boolean)))
        : Array.from(
            new Set(validErrors.map((e) => e.expectedWord.trim()).filter((w) => w && w !== '-')),
          );

      const result: ReadingAnalysisResult = {
        transcribedText,
        durationSeconds: safeDuration,
        wordsPerMinute: Number(parsed.wordsPerMinute) > 0 ? Math.round(Number(parsed.wordsPerMinute)) : computedWpm,
        accuracyPercent: Math.min(100, Math.max(0, Math.round(Number(parsed.accuracyPercent) || 0))),
        errorCount: validErrors.length,
        errors: validErrors,
        focusWords,
        aiAssessment: String(parsed.aiAssessment ?? 'قراءة جيدة مع وجود فرص للتحسن المستمر.'),
        aiNeeds: String(parsed.aiNeeds ?? 'التركيز على وضوح مخارج الحروف والتمهل أثناء القراءة.'),
        suggestedLevel,
      };

      res.json(result);
    } catch (err: unknown) {
      const details = extractErrorDetails(err);
      if (details === 'GEMINI_API_KEY_MISSING') {
        res.status(500).json({
          error: 'مفتاح خدمة الذكاء الاصطناعي غير مضبوط في إعدادات الخادم (Settings > Secrets).',
          details: 'GEMINI_API_KEY is not set in server environment.',
        });
        return;
      }
      console.error('Reading analysis failed:', err);
      res.status(500).json({
        error: 'حدث خطأ أثناء تحليل القراءة بالذكاء الاصطناعي، يرجى المحاولة مرة أخرى.',
        details,
      });
    }
  });

  app.post('/api/reading/submit', async (req, res) => {
    if (!ensureSupabaseReady(res)) return;

    try {
      const rawStudentId = typeof req.body?.studentId === 'string' ? req.body.studentId.trim() : '';
      const rawStudentName = typeof req.body?.studentName === 'string' ? req.body.studentName.trim() : '';
      const rawTeacherId = typeof req.body?.teacherId === 'string' ? req.body.teacherId.trim() : '';
      const passageId = typeof req.body?.passageId === 'string' ? req.body.passageId : '';
      const passageTitle = typeof req.body?.passageTitle === 'string' ? req.body.passageTitle : '';
      const passageText = typeof req.body?.passageText === 'string' ? req.body.passageText : '';

      const errors: ReadingErrorItem[] = Array.isArray(req.body?.errors) ? req.body.errors : [];
      const focusWords: string[] = Array.isArray(req.body?.focusWords)
        ? Array.from(new Set<string>(req.body.focusWords.map((w: unknown) => String(w).trim()).filter(Boolean)))
        : [];
      const suggestedLevel: StudentLevel = VALID_LEVELS.includes(req.body?.suggestedLevel)
        ? req.body.suggestedLevel
        : 'متوسطة';

      let student = rawStudentId ? await getStudentRecordById(rawStudentId).catch(() => null) : null;
      let targetTeacherId: string | null = student?.teacherId || rawTeacherId || null;
      if (!targetTeacherId) {
        const teachers = await listPublicTeachers();
        targetTeacherId = teachers[0]?.id ?? null;
      }

      if (!student) {
        student = await findOrCreateStudentForSubmission({
          studentName: rawStudentName || 'طالبة',
          teacherId: targetTeacherId,
          suggestedLevel,
        });
      }

      const rawAudioBase64 = typeof req.body?.audioBase64 === 'string' ? req.body.audioBase64 : '';
      const rawMimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType : '';
      let cleanMime = rawMimeType.split(';')[0].trim().toLowerCase();
      if (cleanMime === 'video/webm') cleanMime = 'audio/webm';
      const safeAudioBase64 =
        rawAudioBase64 && cleanMime.startsWith('audio/') ? rawAudioBase64 : undefined;

      const submissionId = await saveReadingSubmission({
        student,
        teacherId: targetTeacherId,
        passageId,
        passageTitle,
        passageText,
        transcribedText: String(req.body?.transcribedText ?? ''),
        durationSeconds: Math.max(1, Math.round(Number(req.body?.durationSeconds) || 0)),
        wordsPerMinute: Math.max(0, Math.round(Number(req.body?.wordsPerMinute) || 0)),
        accuracyPercent: Math.min(100, Math.max(0, Math.round(Number(req.body?.accuracyPercent) || 0))),
        errors,
        focusWords,
        aiAssessment: String(req.body?.aiAssessment ?? ''),
        aiNeeds: String(req.body?.aiNeeds ?? ''),
        suggestedLevel,
        audioBase64: safeAudioBase64,
        audioMimeType: safeAudioBase64 ? cleanMime : undefined,
      });

      res.json({
        saved: true,
        submissionId,
        message: 'تم حفظ نتيجة قراءتكِ في قاعدة البيانات وإرسالها إلى لوحة المعلمة بنجاح.',
      });
    } catch (err: unknown) {
      console.error('Failed to save reading to Supabase:', err);
      res.status(500).json({
        error: 'تعذر حفظ النتيجة في قاعدة البيانات Supabase، يرجى المحاولة مجدداً.',
        details: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.get('/api/teacher/lock-status', (req, res) => {
    const status = getLockStatus(getCallerKey(req));
    res.json({
      ...status,
      message: status.locked ? LOCKOUT_MESSAGE : undefined,
      supabase: getSupabaseConfigStatus(),
    });
  });

  app.post('/api/teacher/login', async (req, res) => {
    const callerKey = getCallerKey(req);
    const lock = getLockStatus(callerKey);
    if (lock.locked) {
      res.status(429).json({
        error: LOCKOUT_MESSAGE,
        locked: true,
        lockedUntil: lock.lockedUntil,
        retryAfterSeconds: lock.retryAfterSeconds,
        remainingAttempts: 0,
      });
      return;
    }

    if (!ensureSupabaseReady(res)) return;

    const rawCode = normalizeDigits(String(req.body?.code ?? req.body?.pin ?? '')).trim();
    if (!/^\d{4,12}$/.test(rawCode)) {
      const nextLock = recordFailedLoginAttempt(callerKey);
      if (nextLock.locked) {
        res.status(429).json({
          error: LOCKOUT_MESSAGE,
          locked: true,
          lockedUntil: nextLock.lockedUntil,
          retryAfterSeconds: nextLock.retryAfterSeconds,
          remainingAttempts: 0,
        });
        return;
      }
      res.status(400).json({
        error: `يرجى إدخال رمز دخول رقمي صحيح (من 4 إلى 12 رقماً). المحاولات المتبقية: ${nextLock.remainingAttempts}`,
        locked: false,
        remainingAttempts: nextLock.remainingAttempts,
      });
      return;
    }

    try {
      const teacher = await verifyTeacherAccessCode(rawCode);
      if (!teacher) {
        const nextLock = recordFailedLoginAttempt(callerKey);
        if (nextLock.locked) {
          res.status(429).json({
            error: LOCKOUT_MESSAGE,
            locked: true,
            lockedUntil: nextLock.lockedUntil,
            retryAfterSeconds: nextLock.retryAfterSeconds,
            remainingAttempts: 0,
          });
          return;
        }
        res.status(401).json({
          error: `رمز الدخول غير صحيح. المحاولات المتبقية قبل الإيقاف المؤقت: ${nextLock.remainingAttempts}`,
          locked: false,
          remainingAttempts: nextLock.remainingAttempts,
        });
        return;
      }

      clearLoginAttempts(callerKey);
      const token = createTeacherToken(teacher);
      res.json({ token, teacher, actionPinVerified: false });
    } catch (err: unknown) {
      console.error('Teacher login verification failed:', err);
      const techMessage = err instanceof Error ? err.message : String(err);
      res.status(500).json({
        error: techMessage || 'حدث خطأ تقني أثناء الاتصال بقاعدة البيانات Supabase.',
        supabaseError: true,
      });
    }
  });

  app.post('/api/teacher/verify-action-pin', requireTeacherAuth, async (req: AuthenticatedTeacherRequest, res) => {
    if (!ensureSupabaseReady(res)) return;
    const teacher = req.teacherSession!.teacher;
    const rawPin = normalizeDigits(String(req.body?.actionPin ?? req.body?.pin ?? '')).trim();

    if (!/^\d{6}$/.test(rawPin)) {
      res.status(400).json({
        error: 'يرجى إدخال رمز تحكم صحيح مكون من 6 أرقام.',
        verified: false,
      });
      return;
    }

    try {
      const matched = await verifyTeacherActionPin(teacher.id, rawPin);
      if (!matched) {
        res.status(403).json({
          error: 'رمز التحكم الداخلي غير صحيح، تم إيقاف التعديل.',
          verified: false,
        });
        return;
      }

      req.teacherSession!.actionPinVerified = true;
      res.json({ verified: true, actionPinVerified: true });
    } catch (err: unknown) {
      console.error('Action PIN verification failed:', err);
      const techMessage = err instanceof Error ? err.message : String(err);
      res.status(500).json({
        error: techMessage || 'تعذر التحقق من رمز التحكم في Supabase.',
        verified: false,
        supabaseError: true,
      });
    }
  });

  app.post('/api/teacher/logout', requireTeacherAuth, (req: AuthenticatedTeacherRequest, res) => {
    if (req.authToken) {
      activeTeacherSessions.delete(req.authToken);
    }
    res.json({ ok: true });
  });

  app.get('/api/teacher/dashboard', requireTeacherAuth, async (req: AuthenticatedTeacherRequest, res) => {
    if (!ensureSupabaseReady(res)) return;
    const teacher = req.teacherSession!.teacher;
    try {
      const [{ students, readings }, passages] = await Promise.all([
        listTeacherStudentsWithReadings(teacher.id),
        listTexts(),
      ]);
      res.json({
        teacher,
        actionPinVerified: Boolean(req.teacherSession?.actionPinVerified),
        students,
        passages,
        submissions: readings,
      });
    } catch (err: unknown) {
      console.error('Failed to load teacher dashboard:', err);
      res.status(500).json({
        error: 'تعذر تحميل بيانات لوحة المعلمة من Supabase.',
        details: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post('/api/teacher/students', requireTeacherAuth, requireActionPinVerified, async (req: AuthenticatedTeacherRequest, res) => {
    if (!ensureSupabaseReady(res)) return;
    const teacher = req.teacherSession!.teacher;
    const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const level: StudentLevel = VALID_LEVELS.includes(req.body?.level) ? req.body.level : 'مبتدئة';
    if (!rawName || rawName.length < 2) {
      res.status(400).json({ error: 'يرجى إدخال اسم الطالبة بشكل صحيح.' });
      return;
    }

    try {
      await createTeacherStudent({ teacherId: teacher.id, name: rawName, level });
      const { students, readings } = await listTeacherStudentsWithReadings(teacher.id);
      res.status(201).json({ students, submissions: readings });
    } catch (err: unknown) {
      if (err instanceof Error && err.message === 'STUDENT_ALREADY_EXISTS') {
        res.status(409).json({ error: 'هذه الطالبة مسجلة بالفعل في قائمتكِ.' });
        return;
      }
      console.error('Failed to add student:', err);
      res.status(500).json({
        error: 'تعذر إضافة الطالبة إلى قاعدة البيانات Supabase.',
        details: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.patch('/api/teacher/students/:id', requireTeacherAuth, async (req: AuthenticatedTeacherRequest, res) => {
    if (!ensureSupabaseReady(res)) return;
    const teacher = req.teacherSession!.teacher;
    const id = String(req.params.id ?? '');

    const patch: {
      level?: StudentLevel;
      needsSummary?: string;
      teacherNotes?: string;
      focusWords?: string[];
    } = {};

    if (VALID_LEVELS.includes(req.body?.level)) {
      patch.level = req.body.level;
    }
    if (typeof req.body?.needsSummary === 'string') {
      patch.needsSummary = req.body.needsSummary;
    }
    if (typeof req.body?.teacherNotes === 'string') {
      patch.teacherNotes = req.body.teacherNotes;
    }
    if (Array.isArray(req.body?.focusWords)) {
      patch.focusWords = Array.from(
        new Set<string>(req.body.focusWords.map((w: unknown) => String(w).trim()).filter(Boolean)),
      );
    }

    try {
      const result = await updateTeacherStudent(teacher.id, id, patch);
      if (!result.ok) {
        res.status(404).json({ error: 'سجل الطالبة غير موجود ضمن قائمتكِ.' });
        return;
      }
      const { students } = await listTeacherStudentsWithReadings(teacher.id);
      res.json({ students, savedLocallyOnly: result.savedLocallyOnly });
    } catch (err: unknown) {
      console.error('Failed to update student:', err);
      res.status(500).json({
        error: 'تعذر تحديث بيانات الطالبة في Supabase.',
        details: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.delete('/api/teacher/students/:id', requireTeacherAuth, requireActionPinVerified, async (req: AuthenticatedTeacherRequest, res) => {
    if (!ensureSupabaseReady(res)) return;
    const teacher = req.teacherSession!.teacher;
    const id = String(req.params.id ?? '');

    try {
      const deleted = await deleteTeacherStudent(teacher.id, id);
      if (!deleted) {
        res.status(404).json({ error: 'سجل الطالبة غير موجود ضمن قائمتكِ.' });
        return;
      }
      const { students } = await listTeacherStudentsWithReadings(teacher.id);
      res.json({ students });
    } catch (err: unknown) {
      console.error('Failed to delete student:', err);
      res.status(500).json({
        error: 'تعذر حذف الطالبة من Supabase.',
        details: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.get('/api/teacher/audio/:submissionId', requireTeacherAuth, async (req: AuthenticatedTeacherRequest, res) => {
    if (!ensureSupabaseReady(res)) return;
    const teacher = req.teacherSession!.teacher;
    const submissionId = String(req.params.submissionId ?? '');

    try {
      const audio = await getTeacherReadingAudio(teacher.id, submissionId);
      if (!audio) {
        res.status(404).json({ error: 'التسجيل الصوتي غير متوفر لهذه القراءة.' });
        return;
      }
      res.setHeader('Content-Type', audio.mimeType);
      res.send(audio.buffer);
    } catch (err: unknown) {
      console.error('Failed to fetch reading audio:', err);
      res.status(500).json({ error: 'تعذر تحميل التسجيل الصوتي من قاعدة البيانات.' });
    }
  });

  app.post(
    '/api/teacher/students/:id/pedagogical-advice',
    requireTeacherAuth,
    async (req: AuthenticatedTeacherRequest, res) => {
      if (!ensureSupabaseReady(res)) return;
      const teacher = req.teacherSession!.teacher;
      const id = String(req.params.id ?? '');

      try {
        const detail = await getTeacherStudentDetailForAdvice(teacher.id, id);
        if (!detail) {
          res.status(404).json({ error: 'سجل الطالبة غير موجود ضمن قائمتكِ.' });
          return;
        }

        const { student, readings: studentSubmissions, latestAudio } = detail;

        if (
          studentSubmissions.length === 0 &&
          student.focusWords.length === 0 &&
          !student.needsSummary.trim()
        ) {
          res.status(400).json({
            error: 'لا توجد قراءات صوتية أو أخطاء مسجلة لهذه الطالبة بعد لتوليد نصائح تربوية مخصصة.',
          });
          return;
        }

        const errorFrequency = new Map<string, { count: number; notes: string[]; spoken: string[] }>();
        for (const sub of studentSubmissions) {
          for (const err of sub.errors) {
            const key = `${err.expectedWord} (${err.type})`;
            const existing = errorFrequency.get(key) ?? { count: 0, notes: [], spoken: [] };
            existing.count += 1;
            if (err.note) existing.notes.push(err.note);
            if (err.spokenWord) existing.spoken.push(err.spokenWord);
            errorFrequency.set(key, existing);
          }
        }

        const commonErrorsSummary = Array.from(errorFrequency.entries())
          .sort((a, b) => b[1].count - a[1].count)
          .slice(0, 20)
          .map(
            ([key, info]) =>
              `- ${key}: تكرر ${info.count} مرة | نُطق: ${info.spoken.slice(0, 3).join('، ')} | ملاحظة: ${info.notes[0] || '—'}`,
          )
          .join('\n');

        const submissionHistoryText = studentSubmissions
          .slice(0, 5)
          .map(
            (sub, idx) =>
              `محاولة ${idx + 1} (${sub.passageTitle}): الدقة ${sub.accuracyPercent}%، السرعة ${sub.wordsPerMinute} كلمة/د، المدة ${sub.durationSeconds} ثانية، الأخطاء ${sub.errorCount}. التقييم السابق: ${sub.aiNeeds || sub.aiAssessment}`,
          )
          .join('\n');

        const promptText = [
          `أنتِ مستشارة تربوية متخصصة في تعليم القراءة العربية وتصحيح النطق للمعلمة ${teacher.name} في منصة كنوز المعرفة.`,
          `اسم الطالبة: ${student.name}`,
          `المستوى الحالي المسجل: ${student.level}`,
          `الكلمات المسجلة للتركيز عليها: ${student.focusWords.length > 0 ? student.focusWords.join('، ') : 'لا توجد بعد'}`,
          student.needsSummary ? `ملاحظات المعلمة الحالية: ${student.needsSummary}` : '',
          '',
          'ملخص المحاولات القرائية للطالبة:',
          submissionHistoryText || 'لا توجد محاولات رقمية سابقة، اعتمدي على كلمات التركيز وملاحظات المعلمة.',
          '',
          'الأخطاء الشائعة والمتكررة:',
          commonErrorsSummary || 'لم تُسجّل أخطاء متكررة في الكلمات.',
          '',
          latestAudio
            ? 'مرفق مع هذا الطلب التسجيل الصوتي الأحدث للطالبة. استمعي إليه بعناية لتحليل نبرة الصوت، وضوح مخارج الحروف، التشكيل، المدود، التوقفات، والطلاقة، وادمجيه مع سجل الأخطاء الشائعة أعلاه.'
            : 'لا يتوفر ملف صوتي مرفق لهذه المحاولة، فاعتمدي على سجل الأخطاء الشائعة وكلمات التركيز لتقديم التوصيات التربوية.',
          '',
          'قدّمي تقريراً تربوياً عملياً باللغة العربية الفصحى الميسرة يساعد المعلمة على وضع خطة تحسين فردية لهذه الطالبة.',
        ]
          .filter(Boolean)
          .join('\n');

        const ai = getGeminiClient();
        const adviceInput: string | Array<{ type: 'audio'; mime_type: string; data: string } | { type: 'text'; text: string }> =
          latestAudio
            ? [
                {
                  type: 'audio',
                  mime_type: normalizeAudioMimeType(latestAudio.mimeType),
                  data: cleanBase64Audio(latestAudio.data),
                },
                { type: 'text', text: promptText },
              ]
            : promptText;

        const adviceSchema: Record<string, unknown> = {
          type: 'object',
          properties: {
            commonErrorPatterns: {
              type: 'array',
              description: 'أبرز أنماط الأخطاء الشائعة لدى الطالبة (2 إلى 4 نقاط)',
              items: { type: 'string' },
            },
            voiceObservations: {
              type: 'string',
              description: 'ملاحظات دقيقة حول الأداء الصوتي والنطق ومخارج الحروف والطلاقة',
            },
            pedagogicalAdvice: {
              type: 'string',
              description: 'نصائح تربوية مخصصة ومباشرة للمعلمة لتوجيه هذه الطالبة',
            },
            practiceExercises: {
              type: 'array',
              description: '3 تمارين عملية قصيرة مخصصة لمعالجة أخطاء الطالبة الشائعة',
              items: { type: 'string' },
            },
            recommendedFocusWords: {
              type: 'array',
              description: 'الكلمات التي يُنصح بالتركيز عليها في التدريب القادم',
              items: { type: 'string' },
            },
            recommendedLevel: {
              type: 'string',
              description: 'أحد المستويات فقط: مبتدئة، متوسطة، متقدمة، متميزة',
            },
          },
          required: [
            'commonErrorPatterns',
            'voiceObservations',
            'pedagogicalAdvice',
            'practiceExercises',
            'recommendedFocusWords',
            'recommendedLevel',
          ],
        };

        const rawAdviceJson = await runStructuredJsonWithFallback(ai, adviceInput, adviceSchema, 'low');
        const parsed = JSON.parse(rawAdviceJson) as Partial<PedagogicalAdviceReport>;
        const recommendedLevel: StudentLevel = VALID_LEVELS.includes(parsed.recommendedLevel as StudentLevel)
          ? (parsed.recommendedLevel as StudentLevel)
          : student.level;

        const report: PedagogicalAdviceReport = {
          commonErrorPatterns: Array.isArray(parsed.commonErrorPatterns)
            ? parsed.commonErrorPatterns.map((x) => String(x).trim()).filter(Boolean)
            : [],
          voiceObservations: String(parsed.voiceObservations ?? ''),
          pedagogicalAdvice: String(parsed.pedagogicalAdvice ?? ''),
          practiceExercises: Array.isArray(parsed.practiceExercises)
            ? parsed.practiceExercises.map((x) => String(x).trim()).filter(Boolean)
            : [],
          recommendedFocusWords: Array.isArray(parsed.recommendedFocusWords)
            ? Array.from(new Set<string>(parsed.recommendedFocusWords.map((w) => String(w).trim()).filter(Boolean)))
            : student.focusWords,
          recommendedLevel,
          analyzedAudioIncluded: Boolean(latestAudio),
          submissionsAnalyzed: studentSubmissions.length,
          generatedAt: new Date().toISOString(),
        };

        await updateTeacherStudent(teacher.id, id, { pedagogicalReport: report });
        const { students } = await listTeacherStudentsWithReadings(teacher.id);

        res.json({ report, students });
      } catch (err: unknown) {
        const details = extractErrorDetails(err);
        if (details === 'GEMINI_API_KEY_MISSING') {
          res.status(500).json({
            error: 'مفتاح خدمة الذكاء الاصطناعي غير مضبوط في إعدادات الخادم (Settings > Secrets).',
            details: 'GEMINI_API_KEY is not set in server environment.',
          });
          return;
        }
        console.error('Teacher pedagogical advice generation failed:', err);
        res.status(500).json({
          error: 'حدث خطأ أثناء تحليل التسجيل وتوليد النصائح التربوية، يرجى المحاولة مرة أخرى.',
          details,
        });
      }
    },
  );

  app.post(
    '/api/teacher/weekly-report/summary',
    requireTeacherAuth,
    async (req: AuthenticatedTeacherRequest, res) => {
      if (!ensureSupabaseReady(res)) return;
      const teacher = req.teacherSession!.teacher;

      try {
        const weekKey = typeof req.body?.weekKey === 'string' ? req.body.weekKey.trim() : '';
        const weekLabel = typeof req.body?.weekLabel === 'string' ? req.body.weekLabel.trim() : weekKey || 'الأسبوع الحالي';
        const { students, readings } = await listTeacherStudentsWithReadings(teacher.id);

        if (readings.length === 0) {
          res.status(400).json({ error: 'لا توجد قراءات مسجلة بعد لإعداد خلاصة أسبوعية.' });
          return;
        }

        const toSundayKey = (iso: string): string => {
          const d = new Date(iso);
          const local = new Date(d.getFullYear(), d.getMonth(), d.getDate());
          local.setDate(local.getDate() - local.getDay());
          return `${local.getFullYear()}-${String(local.getMonth() + 1).padStart(2, '0')}-${String(local.getDate()).padStart(2, '0')}`;
        };

        const weekSubs = weekKey ? readings.filter((sub) => toSundayKey(sub.submittedAt) === weekKey) : readings;

        const studentLines = students
          .map((stu) => {
            const allSubs = readings
              .filter((s) => s.studentId === stu.id)
              .sort((a, b) => new Date(a.submittedAt).getTime() - new Date(b.submittedAt).getTime());
            const subsInWeek = weekSubs.filter((s) => s.studentId === stu.id);
            if (allSubs.length === 0) {
              return `- ${stu.name} (المستوى: ${stu.level}): لم ترسل قراءات بعد.`;
            }
            const first = allSubs[0];
            const latest = allSubs[allSubs.length - 1];
            const delta = allSubs.length >= 2 ? latest.accuracyPercent - first.accuracyPercent : 0;
            return `- ${stu.name} (المستوى: ${stu.level}): قراءات الأسبوع ${subsInWeek.length}، إجمالي القراءات ${allSubs.length}، الدقة الأولى ${first.accuracyPercent}% والأحدث ${latest.accuracyPercent}% (التغير ${delta >= 0 ? `+${delta}` : delta}%)، السرعة الأحدث ${latest.wordsPerMinute} كلمة/د، كلمات التركيز: ${stu.focusWords.slice(0, 5).join('، ') || 'لا توجد'}`;
          })
          .join('\n');

        const avgAcc =
          weekSubs.length > 0
            ? Math.round(weekSubs.reduce((s, x) => s + x.accuracyPercent, 0) / weekSubs.length)
            : 0;
        const avgWpm =
          weekSubs.length > 0
            ? Math.round(weekSubs.reduce((s, x) => s + x.wordsPerMinute, 0) / weekSubs.length)
            : 0;

        const prompt = [
          `أنتِ مستشارة تربوية للمعلمة ${teacher.name} في منصة كنوز المعرفة لتعليم القراءة.`,
          `أعدّي خلاصة أسبوعية واضحة وعملية للفترة: ${weekLabel}.`,
          `إجمالي القراءات في هذا الأسبوع: ${weekSubs.length} | متوسط الدقة: ${avgAcc}% | متوسط السرعة: ${avgWpm} كلمة/د.`,
          '',
          'بيانات تطور الطالبات:',
          studentLines,
          '',
          'اكتبي خلاصة باللغة العربية الميسرة تبرز التحسن والتحديات وخطة الأسبوع القادم.',
        ].join('\n');

        const ai = getGeminiClient();
        const weeklySchema: Record<string, unknown> = {
          type: 'object',
          properties: {
            executiveSummary: {
              type: 'string',
              description: 'خلاصة أسبوعية موجزة لتقدم الطالبات في القراءة (2 إلى 4 جمل)',
            },
            topImprovers: {
              type: 'array',
              description: 'الطالبات الأكثر تقدماً أو تميزاً مع ذكر سبب مختصر',
              items: { type: 'string' },
            },
            classFocusAreas: {
              type: 'array',
              description: 'أهم المهارات أو الأخطاء المشتركة التي تحتاج متابعة جماعية',
              items: { type: 'string' },
            },
            nextWeekPlan: {
              type: 'string',
              description: 'توصية عملية موجزة للمعلمة للأسبوع القادم',
            },
          },
          required: ['executiveSummary', 'topImprovers', 'classFocusAreas', 'nextWeekPlan'],
        };

        const rawWeeklyJson = await runStructuredJsonWithFallback(ai, prompt, weeklySchema, 'low');
        const parsed = JSON.parse(rawWeeklyJson) as Partial<WeeklyClassSummary>;
        const summary: WeeklyClassSummary = {
          weekLabel,
          executiveSummary: String(parsed.executiveSummary ?? ''),
          topImprovers: Array.isArray(parsed.topImprovers)
            ? parsed.topImprovers.map((x) => String(x).trim()).filter(Boolean)
            : [],
          classFocusAreas: Array.isArray(parsed.classFocusAreas)
            ? parsed.classFocusAreas.map((x) => String(x).trim()).filter(Boolean)
            : [],
          nextWeekPlan: String(parsed.nextWeekPlan ?? ''),
          generatedAt: new Date().toISOString(),
        };

        res.json({ summary });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : '';
        if (msg === 'GEMINI_API_KEY_MISSING') {
          res.status(500).json({
            error: 'مفتاح خدمة الذكاء الاصطناعي غير مضبوط في إعدادات الخادم (Settings > Secrets).',
          });
          return;
        }
        console.error('Weekly summary generation failed:', err);
        res.status(500).json({
          error: 'حدث خطأ أثناء إعداد الخلاصة الأسبوعية، يرجى المحاولة مرة أخرى.',
        });
      }
    },
  );

  app.post('/api/teacher/passages', requireTeacherAuth, requireActionPinVerified, async (req: AuthenticatedTeacherRequest, res) => {
    if (!ensureSupabaseReady(res)) return;
    const teacher = req.teacherSession!.teacher;
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    const level: StudentLevel = VALID_LEVELS.includes(req.body?.level) ? req.body.level : 'متوسطة';
    const setActive = Boolean(req.body?.setActive);

    if (!title || !text) {
      res.status(400).json({ error: 'يرجى كتابة عنوان النص ومحتواه.' });
      return;
    }

    try {
      const passages = await createText({
        title,
        level,
        text,
        teacherId: teacher.id,
        setActive,
      });
      res.status(201).json({ passages });
    } catch (err: unknown) {
      console.error('Failed to add text:', err);
      res.status(500).json({
        error: 'تعذر حفظ النص في قاعدة البيانات Supabase.',
        details: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.patch('/api/teacher/passages/:id', requireTeacherAuth, requireActionPinVerified, async (req: AuthenticatedTeacherRequest, res) => {
    if (!ensureSupabaseReady(res)) return;
    const id = String(req.params.id ?? '');

    try {
      const passages = await activateText(id);
      res.json({ passages });
    } catch (err: unknown) {
      if (err instanceof Error && err.message === 'TEXT_NOT_FOUND') {
        res.status(404).json({ error: 'النص غير موجود.' });
        return;
      }
      console.error('Failed to activate text:', err);
      res.status(500).json({
        error: 'تعذر اعتماد النص في قاعدة البيانات Supabase.',
        details: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.delete('/api/teacher/passages/:id', requireTeacherAuth, requireActionPinVerified, async (req: AuthenticatedTeacherRequest, res) => {
    if (!ensureSupabaseReady(res)) return;
    const id = String(req.params.id ?? '');

    try {
      const passages = await deleteText(id);
      res.json({ passages });
    } catch (err: unknown) {
      if (err instanceof Error && err.message === 'MUST_KEEP_ONE_TEXT') {
        res.status(400).json({ error: 'يجب الإبقاء على نص قراءة واحد على الأقل للطالبات.' });
        return;
      }
      console.error('Failed to delete text:', err);
      res.status(500).json({
        error: 'تعذر حذف النص من قاعدة البيانات Supabase.',
        details: err instanceof Error ? err.message : String(err),
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Kunooz Al-Ma'rifa server running at http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
