import crypto from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type {
  PedagogicalAdviceReport,
  ReadingErrorItem,
  ReadingPassage,
  ReadingSubmission,
  StudentLevel,
  StudentRecord,
  StudentSearchResult,
  StudentWithLatestSubmission,
  TeacherInfo,
} from './src/types.ts';

const VALID_LEVELS: StudentLevel[] = ['مبتدئة', 'متوسطة', 'متقدمة', 'متميزة'];
const SUPABASE_PROJECT_URL = 'https://eblfhipkvhtnkkqucbul.supabase.co';

export interface SupabaseConfigStatus {
  configured: boolean;
  message?: string;
}

let cachedClient: SupabaseClient | null = null;
let cachedConfigKey = '';
const knownMissingColumns = new Map<string, Set<string>>();

function extractMissingColumn(errorMessage: string): string | null {
  const pgrstMatch = errorMessage.match(/Could not find the '([^']+)' column/i);
  if (pgrstMatch?.[1]) return pgrstMatch[1];
  const pgMatch = errorMessage.match(/column\s+"?(?:[a-zA-Z0-9_]+\.)?([a-zA-Z0-9_]+)"?\s+(?:of relation\s+"[^"]+"\s+)?does not exist/i);
  if (pgMatch?.[1]) return pgMatch[1];
  return null;
}

function filterKnownColumns(
  table: string,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  const missing = knownMissingColumns.get(table);
  if (!missing || missing.size === 0) return { ...payload };
  const next: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (!missing.has(k)) next[k] = v;
  }
  return next;
}

function markColumnMissing(table: string, column: string): void {
  let set = knownMissingColumns.get(table);
  if (!set) {
    set = new Set<string>();
    knownMissingColumns.set(table, set);
  }
  set.add(column);
}

async function insertFittingSchema(
  supabase: SupabaseClient,
  table: string,
  rawPayload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const payload = filterKnownColumns(table, rawPayload);
  for (let attempt = 0; attempt < 25; attempt++) {
    if (Object.keys(payload).length === 0) {
      throw new Error(`لم يتبقَ أي عمود صالح للحفظ في جدول ${table}.`);
    }
    const { data, error } = await supabase.from(table).insert(payload).select('*').single();
    if (!error) {
      return (data ?? {}) as Record<string, unknown>;
    }
    const missingCol = extractMissingColumn(error.message || '');
    if (missingCol && Object.prototype.hasOwnProperty.call(payload, missingCol)) {
      markColumnMissing(table, missingCol);
      delete payload[missingCol];
      continue;
    }
    const details = [error.message, error.details, error.hint, error.code ? `(code: ${error.code})` : '']
      .filter(Boolean)
      .join(' | ');
    throw new Error(`تعذر الحفظ في جدول ${table}: ${details}`);
  }
  throw new Error(`تعذر مواءمة أعمدة جدول ${table} بعد عدة محاولات.`);
}

async function updateStudentFittingSchema(
  supabase: SupabaseClient,
  teacherId: string | null,
  studentId: string,
  rawPayload: Record<string, unknown>,
): Promise<{ ok: boolean; savedLocallyOnly: boolean }> {
  const payload = filterKnownColumns('students', rawPayload);
  for (let attempt = 0; attempt < 15; attempt++) {
    if (Object.keys(payload).length === 0) {
      return { ok: true, savedLocallyOnly: true };
    }
    let query = supabase.from('students').update(payload).eq('id', studentId);
    if (teacherId) {
      query = query.eq('teacher_id', teacherId);
    }
    const { data, error } = await query.select('id').maybeSingle();
    if (!error) {
      return { ok: Boolean(data), savedLocallyOnly: false };
    }
    const missingCol = extractMissingColumn(error.message || '');
    if (missingCol && Object.prototype.hasOwnProperty.call(payload, missingCol)) {
      markColumnMissing('students', missingCol);
      delete payload[missingCol];
      continue;
    }
    throw new Error(`تعذر تحديث سجل الطالبة: ${error.message}`);
  }
  return { ok: true, savedLocallyOnly: true };
}

export function getSupabaseConfigStatus(): SupabaseConfigStatus {
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim() || (process.env.SUPABASE_ANON_KEY || '').trim();

  if (!key) {
    return {
      configured: false,
      message:
        'مفتاح الاتصال بـ Supabase (SUPABASE_SERVICE_ROLE_KEY أو SUPABASE_ANON_KEY) غير مضبوط في إعدادات الأسرار (Settings > Secrets).',
    };
  }
  return { configured: true };
}

export function getSupabaseClient(): SupabaseClient {
  const status = getSupabaseConfigStatus();
  if (!status.configured) {
    throw new Error(status.message || 'SUPABASE_NOT_CONFIGURED');
  }
  const url = SUPABASE_PROJECT_URL;
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim() || (process.env.SUPABASE_ANON_KEY || '').trim();
  const configKey = `${url}|${key}`;

  if (!cachedClient || cachedConfigKey !== configKey) {
    cachedClient = createClient(url, key, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
    cachedConfigKey = configKey;
  }
  return cachedClient;
}

export function normalizeArabicName(input: string): string {
  return input
    .trim()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export function countWords(text: string): number {
  const cleaned = text.trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).length;
}

function asLevel(val: unknown, fallback: StudentLevel = 'متوسطة'): StudentLevel {
  return typeof val === 'string' && VALID_LEVELS.includes(val as StudentLevel)
    ? (val as StudentLevel)
    : fallback;
}

function asStringArray(val: unknown): string[] {
  if (Array.isArray(val)) {
    return Array.from(new Set(val.map((x) => String(x).trim()).filter(Boolean)));
  }
  if (typeof val === 'string' && val.trim()) {
    try {
      const parsed = JSON.parse(val);
      if (Array.isArray(parsed)) {
        return Array.from(new Set(parsed.map((x) => String(x).trim()).filter(Boolean)));
      }
    } catch {
      return Array.from(
        new Set(
          val
            .split(/[,،\n]+/)
            .map((x) => x.trim())
            .filter(Boolean),
        ),
      );
    }
  }
  return [];
}

function asErrorsArray(val: unknown): ReadingErrorItem[] {
  const raw = Array.isArray(val)
    ? val
    : typeof val === 'string' && val.trim()
      ? (() => {
          try {
            const parsed = JSON.parse(val);
            return Array.isArray(parsed) ? parsed : [];
          } catch {
            return [];
          }
        })()
      : [];

  return raw.map((item) => {
    const obj = (item ?? {}) as Record<string, unknown>;
    const t = String(obj.type ?? '');
    return {
      expectedWord: String(obj.expectedWord ?? obj.expected_word ?? ''),
      spokenWord: String(obj.spokenWord ?? obj.spoken_word ?? ''),
      type:
        t === 'omission' || t === 'substitution' || t === 'addition' || t === 'pronunciation'
          ? t
          : 'pronunciation',
      note: String(obj.note ?? ''),
    };
  });
}

function asPedagogicalReport(val: unknown): PedagogicalAdviceReport | null {
  if (!val) return null;
  let obj: Record<string, unknown> | null = null;
  if (typeof val === 'object' && !Array.isArray(val)) {
    obj = val as Record<string, unknown>;
  } else if (typeof val === 'string' && val.trim()) {
    try {
      const parsed = JSON.parse(val);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  if (!obj) return null;
  return {
    commonErrorPatterns: asStringArray(obj.commonErrorPatterns),
    voiceObservations: String(obj.voiceObservations ?? ''),
    pedagogicalAdvice: String(obj.pedagogicalAdvice ?? ''),
    practiceExercises: asStringArray(obj.practiceExercises),
    recommendedFocusWords: asStringArray(obj.recommendedFocusWords),
    recommendedLevel: asLevel(obj.recommendedLevel, 'متوسطة'),
    analyzedAudioIncluded: Boolean(obj.analyzedAudioIncluded),
    submissionsAnalyzed: Number(obj.submissionsAnalyzed) || 0,
    generatedAt: String(obj.generatedAt ?? new Date().toISOString()),
  };
}

function mapTeacherRow(row: Record<string, unknown>): TeacherInfo {
  return {
    id: String(row.id ?? ''),
    name: String(row.name ?? row.teacher_name ?? row.display_name ?? 'معلمة'),
  };
}

function unpackTextContent(raw: string): {
  title: string | null;
  level: StudentLevel | null;
  teacherId: string | null;
  text: string;
} {
  const normalized = raw.replace(/\r\n/g, '\n');
  let title: string | null = null;
  let level: StudentLevel | null = null;
  let teacherId: string | null = null;

  const lines = normalized.split('\n');
  let consumed = 0;
  while (consumed < lines.length && consumed < 5) {
    const line = lines[consumed].trim();
    const titleMatch = line.match(/^\[العنوان:\s*(.+?)\]$/);
    if (titleMatch) {
      title = titleMatch[1].trim();
      consumed += 1;
      continue;
    }
    const levelMatch = line.match(/^\[المستوى:\s*(.+?)\]$/);
    if (levelMatch) {
      level = asLevel(levelMatch[1].trim(), 'متوسطة');
      consumed += 1;
      continue;
    }
    const teacherMatch = line.match(/^\[المعلمة:\s*(.+?)\]$/);
    if (teacherMatch) {
      teacherId = teacherMatch[1].trim();
      consumed += 1;
      continue;
    }
    break;
  }

  const cleanBody = lines.slice(consumed).join('\n').trim();
  return { title, level, teacherId, text: cleanBody || raw.trim() };
}

function mapTextRow(row: Record<string, unknown>): ReadingPassage {
  const id = String(row.id ?? '');
  const rawBody = String(row.content ?? row.text ?? row.body ?? '');
  const unpacked = unpackTextContent(rawBody);

  const rowTitle = typeof row.title === 'string' && row.title.trim() ? row.title.trim() : null;
  const resolvedTitle = rowTitle ?? unpacked.title ?? 'نص قراءة';
  const resolvedText =
    row.content !== undefined || row.text !== undefined || row.body !== undefined
      ? unpacked.text
      : rawBody;
  const resolvedLevel = row.level
    ? asLevel(row.level, 'متوسطة')
    : unpacked.level ?? 'متوسطة';
  const resolvedTeacherId = row.teacher_id
    ? String(row.teacher_id)
    : unpacked.teacherId ?? null;

  return {
    id,
    title: resolvedTitle,
    level: resolvedLevel,
    text: resolvedText,
    wordCount: Number(row.word_count ?? row.wordCount) || countWords(resolvedText),
    isActive: Boolean(row.is_active ?? row.isActive ?? false),
    teacherId: resolvedTeacherId,
    createdAt: String(row.created_at ?? row.createdAt ?? new Date().toISOString()),
  };
}

function mapStudentRow(row: Record<string, unknown>): StudentRecord {
  const name = String(row.name ?? row.student_name ?? '');
  return {
    id: String(row.id ?? ''),
    teacherId: row.teacher_id ? String(row.teacher_id) : null,
    name,
    normalizedName: String(row.normalized_name ?? normalizeArabicName(name)),
    level: asLevel(row.initial_level ?? row.level, 'مبتدئة'),
    needsSummary: String(row.needs_summary ?? row.needsSummary ?? ''),
    focusWords: asStringArray(row.focus_words ?? row.focusWords),
    teacherNotes: String(row.teacher_notes ?? row.teacherNotes ?? ''),
    latestSubmissionId: row.latest_reading_id
      ? String(row.latest_reading_id)
      : row.latest_submission_id
        ? String(row.latest_submission_id)
        : null,
    pedagogicalReport: asPedagogicalReport(row.pedagogical_report ?? row.pedagogicalReport),
    createdAt: String(row.created_at ?? row.createdAt ?? new Date().toISOString()),
    updatedAt: String(row.updated_at ?? row.created_at ?? row.updatedAt ?? new Date().toISOString()),
  };
}

function mapReadingRow(row: Record<string, unknown>, includeAudioData = false): ReadingSubmission {
  const audioBase64 = row.audio_base64 ? String(row.audio_base64) : '';
  const hasAudio = Boolean(row.has_audio_recording ?? row.audio_url ?? audioBase64);
  const errors = asErrorsArray(row.errors);
  const focusWords = asStringArray(row.missed_words ?? row.focus_words);
  return {
    id: String(row.id ?? ''),
    studentId: String(row.student_id ?? row.studentId ?? ''),
    teacherId: row.teacher_id ? String(row.teacher_id) : null,
    studentName: String(row.student_name ?? row.studentName ?? ''),
    passageId: String(row.text_id ?? row.passage_id ?? ''),
    passageTitle: String(row.text_title ?? row.passage_title ?? ''),
    passageText: String(row.passage_text ?? row.text_content ?? ''),
    transcribedText: String(row.transcribed_text ?? ''),
    durationSeconds: Math.max(1, Math.round(Number(row.duration_seconds) || 0)),
    wordsPerMinute: Math.max(0, Math.round(Number(row.wpm ?? row.words_per_minute) || 0)),
    accuracyPercent: Math.min(
      100,
      Math.max(0, Math.round(Number(row.accuracy ?? row.accuracy_percent) || 0)),
    ),
    errorCount: Number(row.error_count) || errors.length || focusWords.length,
    errors,
    focusWords,
    aiAssessment: String(row.ai_assessment ?? ''),
    aiNeeds: String(row.ai_needs ?? ''),
    suggestedLevel: asLevel(row.suggested_level, 'متوسطة'),
    submittedAt: String(row.created_at ?? row.submitted_at ?? new Date().toISOString()),
    hasAudioRecording: hasAudio,
    audioMimeType: row.audio_mime_type ? String(row.audio_mime_type) : undefined,
    audioFileName: includeAudioData && audioBase64 ? audioBase64 : undefined,
  };
}

function timingSafeMatch(stored: string, candidate: string): boolean {
  const cleanStored = stored.trim();
  const cleanCandidate = candidate.trim();
  if (!cleanStored || !cleanCandidate) return false;

  // Support scrypt hash stored as "salt:hexHash"
  if (cleanStored.includes(':') && cleanStored.length > 64) {
    const [salt, hexHash] = cleanStored.split(':');
    if (salt && hexHash) {
      const derived = crypto.scryptSync(cleanCandidate, salt, 64);
      const expected = Buffer.from(hexHash, 'hex');
      if (derived.length === expected.length) {
        return crypto.timingSafeEqual(derived, expected);
      }
    }
  }

  // Constant-time comparison via SHA-256 digest (handles plaintext or sha256 hex codes safely)
  const expectedDigest = crypto.createHash('sha256').update(cleanStored).digest();
  const actualDigest = crypto.createHash('sha256').update(cleanCandidate).digest();
  return crypto.timingSafeEqual(expectedDigest, actualDigest);
}

export async function listPublicTeachers(): Promise<TeacherInfo[]> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.from('teachers').select('*').order('name', { ascending: true });
  if (error) {
    throw new Error(`تعذر قراءة قائمة المعلمات من Supabase: ${error.message}`);
  }
  return (data ?? []).map((row) => mapTeacherRow(row as Record<string, unknown>));
}

export async function verifyTeacherAccessCode(code: string): Promise<TeacherInfo | null> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.from('teachers').select('*');
  if (error) {
    const details = [error.message, error.details, error.hint, error.code ? `(code: ${error.code})` : '']
      .filter(Boolean)
      .join(' | ');
    throw new Error(`خطأ Supabase أثناء قراءة جدول teachers: ${details}`);
  }

  const rows = (data ?? []) as Record<string, unknown>[];
  if (rows.length === 0) {
    throw new Error(
      'جدول teachers عاد فارغاً من Supabase (لا توجد صفوف مقروءة — تأكدي من وجود المعلمات أو من صلاحيات RLS ومفتاح SUPABASE_SERVICE_ROLE_KEY).',
    );
  }

  if (!rows.some((r) => Object.prototype.hasOwnProperty.call(r, 'pin'))) {
    throw new Error('عمود pin غير موجود في جدول teachers في قاعدة البيانات Supabase.');
  }

  const normalizedCandidate = String(code ?? '').trim();
  if (!normalizedCandidate) return null;

  for (const row of rows) {
    const storedPin = String(row.pin ?? '').trim();
    if (storedPin && timingSafeMatch(storedPin, normalizedCandidate)) {
      return mapTeacherRow(row);
    }
  }
  return null;
}

export async function verifyTeacherActionPin(
  teacherId: string,
  actionPin: string,
): Promise<boolean> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('teachers')
    .select('*')
    .eq('id', teacherId)
    .maybeSingle();

  if (error) {
    const details = [error.message, error.details, error.hint, error.code ? `(code: ${error.code})` : '']
      .filter(Boolean)
      .join(' | ');
    throw new Error(`خطأ Supabase أثناء التحقق من رمز التحكم: ${details}`);
  }

  if (!data) {
    throw new Error('لم يتم العثور على سجل المعلمة في جدول teachers في Supabase.');
  }

  const row = data as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(row, 'action_pin')) {
    throw new Error('عمود action_pin غير موجود في جدول teachers في قاعدة البيانات Supabase.');
  }

  const storedPin = String(row.action_pin ?? '').trim();
  const candidate = String(actionPin ?? '').trim();
  if (!storedPin || !candidate) return false;

  return timingSafeMatch(storedPin, candidate);
}

export async function searchPublicStudents(
  query: string,
  limit = 12,
): Promise<StudentSearchResult[]> {
  const normalizedQuery = normalizeArabicName(query);
  if (!normalizedQuery) return [];

  const safeLimit = Math.max(1, Math.min(25, Math.floor(limit)));
  const supabase = getSupabaseClient();

  const [studentsRes, teachers] = await Promise.all([
    supabase.from('students').select('*'),
    listPublicTeachers().catch(() => [] as TeacherInfo[]),
  ]);

  if (studentsRes.error) {
    throw new Error(`تعذر البحث في قائمة الطالبات من Supabase: ${studentsRes.error.message}`);
  }

  const teacherNameById = new Map<string, string>();
  for (const t of teachers) {
    if (t.id) teacherNameById.set(t.id, t.name);
  }

  const scored: Array<{ rank: number; item: StudentSearchResult }> = [];
  for (const raw of (studentsRes.data ?? []) as Record<string, unknown>[]) {
    const id = String(raw.id ?? '').trim();
    const name = String(raw.name ?? raw.student_name ?? raw.full_name ?? '').trim();
    if (!id || !name) continue;

    const normalizedName = normalizeArabicName(name);
    if (!normalizedName.includes(normalizedQuery)) continue;

    let rank = 3;
    if (normalizedName === normalizedQuery) {
      rank = 0;
    } else if (normalizedName.startsWith(normalizedQuery)) {
      rank = 1;
    } else if (normalizedName.split(' ').some((part) => part.startsWith(normalizedQuery))) {
      rank = 2;
    }

    const rawTeacherId = raw.teacher_id ?? raw.teacherId;
    const teacherId = rawTeacherId ? String(rawTeacherId) : null;
    scored.push({
      rank,
      item: {
        id,
        name,
        level: asLevel(raw.initial_level ?? raw.level, 'مبتدئة'),
        teacherId,
        teacherName: teacherId ? teacherNameById.get(teacherId) ?? null : null,
      },
    });
  }

  scored.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    return a.item.name.localeCompare(b.item.name, 'ar');
  });

  return scored.slice(0, safeLimit).map((entry) => entry.item);
}

export async function getStudentRecordById(studentId: string): Promise<StudentRecord | null> {
  const cleanId = studentId.trim();
  if (!cleanId) return null;
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('students')
    .select('*')
    .eq('id', cleanId)
    .maybeSingle();
  if (error) {
    throw new Error(`تعذر جلب سجل الطالبة المحدد من Supabase: ${error.message}`);
  }
  return data ? mapStudentRow(data as Record<string, unknown>) : null;
}

export async function listTexts(): Promise<ReadingPassage[]> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.from('texts').select('*');
  if (error) {
    throw new Error(`تعذر جلب نصوص القراءة من Supabase: ${error.message}`);
  }
  const mapped = (data ?? [])
    .map((row) => mapTextRow(row as Record<string, unknown>))
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  if (mapped.length > 0 && !mapped.some((p) => p.isActive)) {
    return mapped.map((p, idx) => ({ ...p, isActive: idx === 0 }));
  }
  return mapped;
}

export async function createText(input: {
  title: string;
  level: StudentLevel;
  text: string;
  teacherId: string;
  setActive: boolean;
}): Promise<ReadingPassage[]> {
  const supabase = getSupabaseClient();
  const { data: inserted, error } = await supabase
    .from('texts')
    .insert({
      teacher_id: input.teacherId,
      title: input.title.trim(),
      level: input.level,
      content: input.text.trim(),
      is_active: input.setActive,
    })
    .select('*')
    .single();

  if (error || !inserted) {
    const details = error
      ? [error.message, error.details, error.hint, error.code ? `(code: ${error.code})` : '']
          .filter(Boolean)
          .join(' | ')
      : 'لم يتم إرجاع السجل المحفوظ.';
    throw new Error(`تعذر الحفظ في جدول texts: ${details}`);
  }

  const insertedId = String((inserted as Record<string, unknown>).id ?? '').trim();
  if (input.setActive && insertedId) {
    await supabase
      .from('texts')
      .update({ is_active: false })
      .neq('id', insertedId)
      .eq('is_active', true);
  }

  return listTexts();
}

export async function activateText(textId: string): Promise<ReadingPassage[]> {
  const supabase = getSupabaseClient();
  const { data: target, error: findError } = await supabase
    .from('texts')
    .select('id')
    .eq('id', textId)
    .maybeSingle();
  if (findError) {
    throw new Error(`تعذر البحث عن النص: ${findError.message}`);
  }
  if (!target) {
    throw new Error('TEXT_NOT_FOUND');
  }

  const { error: activateErr } = await supabase
    .from('texts')
    .update({ is_active: true })
    .eq('id', textId);
  if (activateErr) {
    throw new Error(`تعذر اعتماد النص في Supabase: ${activateErr.message}`);
  }

  await supabase
    .from('texts')
    .update({ is_active: false })
    .neq('id', textId)
    .eq('is_active', true);

  return listTexts();
}

export async function deleteText(textId: string): Promise<ReadingPassage[]> {
  const supabase = getSupabaseClient();
  const existing = await listTexts();
  if (existing.length <= 1) {
    throw new Error('MUST_KEEP_ONE_TEXT');
  }
  const { error } = await supabase.from('texts').delete().eq('id', textId);
  if (error) {
    throw new Error(`تعذر حذف النص من Supabase: ${error.message}`);
  }

  const after = await listTexts();
  if (after.length > 0 && !after.some((p) => p.isActive)) {
    await supabase.from('texts').update({ is_active: true }).eq('id', after[0].id);
    return listTexts();
  }
  return after;
}

export async function listTeacherStudentsWithReadings(teacherId: string): Promise<{
  students: StudentWithLatestSubmission[];
  readings: ReadingSubmission[];
}> {
  const supabase = getSupabaseClient();

  const { data: studentRows, error: studentErr } = await supabase
    .from('students')
    .select('*')
    .eq('teacher_id', teacherId);
  if (studentErr) {
    throw new Error(`تعذر قراءة سجل الطالبات من Supabase: ${studentErr.message}`);
  }

  const { data: readingRows, error: readingErr } = await supabase
    .from('readings')
    .select('*')
    .eq('teacher_id', teacherId);
  if (readingErr) {
    throw new Error(`تعذر قراءة سجل القراءات من Supabase: ${readingErr.message}`);
  }

  const students = (studentRows ?? []).map((r) => mapStudentRow(r as Record<string, unknown>));
  const readings = (readingRows ?? [])
    .map((r) => mapReadingRow(r as Record<string, unknown>, false))
    .sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime());

  const readingsByStudent = new Map<string, ReadingSubmission[]>();
  for (const reading of readings) {
    const list = readingsByStudent.get(reading.studentId) ?? [];
    list.push(reading);
    readingsByStudent.set(reading.studentId, list);
  }

  const enriched: StudentWithLatestSubmission[] = students
    .map((student) => {
      const studentReadings = (readingsByStudent.get(student.id) ?? []).sort(
        (a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime(),
      );
      return {
        ...student,
        latestSubmission: studentReadings[0] ?? null,
        submissionCount: studentReadings.length,
      };
    })
    .sort((a, b) => {
      const aTime = a.latestSubmission ? new Date(a.latestSubmission.submittedAt).getTime() : 0;
      const bTime = b.latestSubmission ? new Date(b.latestSubmission.submittedAt).getTime() : 0;
      if (aTime !== bTime) return bTime - aTime;
      return a.name.localeCompare(b.name, 'ar');
    });

  return { students: enriched, readings };
}

export async function findOrCreateStudentForSubmission(input: {
  studentName: string;
  teacherId: string | null;
  suggestedLevel: StudentLevel;
}): Promise<StudentRecord> {
  const supabase = getSupabaseClient();
  const effectiveName = input.studentName.trim() || 'طالبة';
  const normalized = normalizeArabicName(effectiveName);

  let query = supabase.from('students').select('*');
  if (input.teacherId) {
    query = query.eq('teacher_id', input.teacherId);
  }
  const { data: rows, error: findErr } = await query;
  if (findErr) {
    throw new Error(`تعذر البحث عن سجل الطالبة: ${findErr.message}`);
  }
  const matched = ((rows ?? []) as Record<string, unknown>[]).find(
    (r) => normalizeArabicName(String(r.name ?? r.student_name ?? '')) === normalized,
  );
  if (matched) {
    return mapStudentRow(matched);
  }

  const created = await insertFittingSchema(supabase, 'students', {
    teacher_id: input.teacherId,
    name: effectiveName,
    initial_level: input.suggestedLevel,
  });
  return mapStudentRow(created);
}

export async function createTeacherStudent(input: {
  teacherId: string;
  name: string;
  level: StudentLevel;
}): Promise<StudentRecord> {
  const supabase = getSupabaseClient();
  const cleanName = input.name.trim();
  const normalized = normalizeArabicName(cleanName);

  const { data: existingRows, error: dupErr } = await supabase
    .from('students')
    .select('*')
    .eq('teacher_id', input.teacherId);
  if (dupErr) {
    throw new Error(`تعذر التحقق من تكرار الاسم: ${dupErr.message}`);
  }
  const duplicate = ((existingRows ?? []) as Record<string, unknown>[]).find(
    (r) => normalizeArabicName(String(r.name ?? r.student_name ?? '')) === normalized,
  );
  if (duplicate) {
    throw new Error('STUDENT_ALREADY_EXISTS');
  }

  const created = await insertFittingSchema(supabase, 'students', {
    teacher_id: input.teacherId,
    name: cleanName,
    initial_level: input.level,
  });
  return mapStudentRow(created);
}

export async function updateTeacherStudent(
  teacherId: string,
  studentId: string,
  patch: {
    level?: StudentLevel;
    needsSummary?: string;
    teacherNotes?: string;
    focusWords?: string[];
    pedagogicalReport?: PedagogicalAdviceReport;
  },
): Promise<{ ok: boolean; savedLocallyOnly: boolean }> {
  const supabase = getSupabaseClient();
  const updatePayload: Record<string, unknown> = {};
  if (patch.level !== undefined) updatePayload.initial_level = patch.level;
  if (patch.needsSummary !== undefined) updatePayload.needs_summary = patch.needsSummary;
  if (patch.teacherNotes !== undefined) updatePayload.teacher_notes = patch.teacherNotes;
  if (patch.focusWords !== undefined) updatePayload.focus_words = patch.focusWords;
  if (patch.pedagogicalReport !== undefined) {
    updatePayload.pedagogical_report = patch.pedagogicalReport;
  }
  if (Object.keys(updatePayload).length === 0) {
    return { ok: true, savedLocallyOnly: false };
  }

  return updateStudentFittingSchema(supabase, teacherId, studentId, updatePayload);
}

export async function deleteTeacherStudent(teacherId: string, studentId: string): Promise<boolean> {
  const supabase = getSupabaseClient();
  const { data: owned, error: findErr } = await supabase
    .from('students')
    .select('id')
    .eq('id', studentId)
    .eq('teacher_id', teacherId)
    .maybeSingle();
  if (findErr) {
    throw new Error(`تعذر التحقق من سجل الطالبة: ${findErr.message}`);
  }
  if (!owned) return false;

  await supabase.from('readings').delete().eq('student_id', studentId).eq('teacher_id', teacherId);
  const { error: delErr } = await supabase
    .from('students')
    .delete()
    .eq('id', studentId)
    .eq('teacher_id', teacherId);
  if (delErr) {
    throw new Error(`تعذر حذف الطالبة من Supabase: ${delErr.message}`);
  }
  return true;
}

export async function saveReadingSubmission(input: {
  student: StudentRecord;
  teacherId: string | null;
  passageId: string;
  passageTitle: string;
  passageText: string;
  transcribedText: string;
  durationSeconds: number;
  wordsPerMinute: number;
  accuracyPercent: number;
  errors: ReadingErrorItem[];
  focusWords: string[];
  aiAssessment: string;
  aiNeeds: string;
  suggestedLevel: StudentLevel;
  audioBase64?: string;
  audioMimeType?: string;
}): Promise<string> {
  const supabase = getSupabaseClient();
  const inserted = await insertFittingSchema(supabase, 'readings', {
    teacher_id: input.teacherId,
    student_id: input.student.id || null,
    student_name: input.student.name,
    text_title: input.passageTitle.trim() || 'نص قراءة',
    accuracy: Math.min(100, Math.max(0, Math.round(input.accuracyPercent))),
    wpm: Math.max(0, Math.round(input.wordsPerMinute)),
    duration_seconds: Math.max(1, Math.round(input.durationSeconds)),
    missed_words: input.focusWords.join('، '),
  });

  return String(inserted.id ?? '');
}

export async function getTeacherReadingAudio(
  teacherId: string,
  readingId: string,
): Promise<{ buffer: Buffer; mimeType: string } | null> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('readings')
    .select('*')
    .eq('id', readingId)
    .eq('teacher_id', teacherId)
    .maybeSingle();
  if (error) {
    throw new Error(`تعذر تحميل التسجيل الصوتي: ${error.message}`);
  }
  if (!data?.audio_base64) return null;

  const raw = String(data.audio_base64);
  const cleanB64 = raw.includes(',') ? raw.split(',').pop() ?? '' : raw;
  if (!cleanB64) return null;

  return {
    buffer: Buffer.from(cleanB64, 'base64'),
    mimeType: data.audio_mime_type ? String(data.audio_mime_type) : 'audio/webm',
  };
}

export async function getTeacherStudentDetailForAdvice(
  teacherId: string,
  studentId: string,
): Promise<{
  student: StudentRecord;
  readings: ReadingSubmission[];
  latestAudio: { mimeType: string; data: string } | null;
} | null> {
  const supabase = getSupabaseClient();
  const { data: studentRow, error: studentErr } = await supabase
    .from('students')
    .select('*')
    .eq('id', studentId)
    .eq('teacher_id', teacherId)
    .maybeSingle();
  if (studentErr) {
    throw new Error(`تعذر جلب بيانات الطالبة: ${studentErr.message}`);
  }
  if (!studentRow) return null;

  const { data: readingRows, error: readingErr } = await supabase
    .from('readings')
    .select('*')
    .eq('student_id', studentId)
    .eq('teacher_id', teacherId);
  if (readingErr) {
    throw new Error(`تعذر جلب سجل القراءات: ${readingErr.message}`);
  }

  const rows = ((readingRows ?? []) as Record<string, unknown>[]).sort((a, b) => {
    const aDate = new Date(String(a.submitted_at ?? a.created_at ?? 0)).getTime();
    const bDate = new Date(String(b.submitted_at ?? b.created_at ?? 0)).getTime();
    return bDate - aDate;
  });
  const readings = rows.map((r) => mapReadingRow(r, false));
  const rowWithAudio = rows.find((r) => Boolean(r.audio_base64));
  let latestAudio: { mimeType: string; data: string } | null = null;
  if (rowWithAudio?.audio_base64) {
    const raw = String(rowWithAudio.audio_base64);
    const cleanB64 = raw.includes(',') ? raw.split(',').pop() ?? '' : raw;
    if (cleanB64) {
      latestAudio = {
        mimeType: rowWithAudio.audio_mime_type ? String(rowWithAudio.audio_mime_type) : 'audio/webm',
        data: cleanB64,
      };
    }
  }

  return {
    student: mapStudentRow(studentRow as Record<string, unknown>),
    readings,
    latestAudio,
  };
}
