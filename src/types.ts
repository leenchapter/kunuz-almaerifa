export type StudentLevel = 'مبتدئة' | 'متوسطة' | 'متقدمة' | 'متميزة';

export type ReadingErrorType = 'omission' | 'substitution' | 'addition' | 'pronunciation';

export interface ReadingErrorItem {
  expectedWord: string;
  spokenWord: string;
  type: ReadingErrorType;
  note: string;
}

export interface TeacherInfo {
  id: string;
  name: string;
}

export interface StudentSearchResult {
  id: string;
  name: string;
  level: StudentLevel;
  teacherId?: string | null;
  teacherName?: string | null;
}

export interface SupabaseStatus {
  configured: boolean;
  message?: string;
}

export interface ReadingPassage {
  id: string;
  title: string;
  level: StudentLevel;
  text: string;
  wordCount: number;
  isActive: boolean;
  teacherId?: string | null;
  createdAt: string;
}

export interface ReadingAnalysisResult {
  transcribedText: string;
  durationSeconds: number;
  wordsPerMinute: number;
  accuracyPercent: number;
  errorCount: number;
  errors: ReadingErrorItem[];
  focusWords: string[];
  aiAssessment: string;
  aiNeeds: string;
  suggestedLevel: StudentLevel;
}

export interface ReadingSubmission extends ReadingAnalysisResult {
  id: string;
  studentId: string;
  teacherId?: string | null;
  studentName: string;
  passageId: string;
  passageTitle: string;
  passageText: string;
  submittedAt: string;
  hasAudioRecording?: boolean;
  audioMimeType?: string;
  audioFileName?: string;
}

export interface PedagogicalAdviceReport {
  commonErrorPatterns: string[];
  voiceObservations: string;
  pedagogicalAdvice: string;
  practiceExercises: string[];
  recommendedFocusWords: string[];
  recommendedLevel: StudentLevel;
  analyzedAudioIncluded: boolean;
  submissionsAnalyzed: number;
  generatedAt: string;
}

export interface StudentRecord {
  id: string;
  teacherId?: string | null;
  name: string;
  normalizedName: string;
  level: StudentLevel;
  needsSummary: string;
  focusWords: string[];
  teacherNotes: string;
  latestSubmissionId: string | null;
  pedagogicalReport?: PedagogicalAdviceReport | null;
  createdAt: string;
  updatedAt: string;
}

export interface StudentWithLatestSubmission extends StudentRecord {
  latestSubmission: ReadingSubmission | null;
  submissionCount: number;
}

export interface WeeklyClassSummary {
  weekLabel: string;
  executiveSummary: string;
  topImprovers: string[];
  classFocusAreas: string[];
  nextWeekPlan: string;
  generatedAt: string;
}

