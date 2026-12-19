import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Mic,
  Pause,
  Play,
  RotateCcw,
  Search,
  Send,
  Square,
  User,
  Volume2,
  X,
} from 'lucide-react';
import type {
  ReadingAnalysisResult,
  ReadingPassage,
  StudentSearchResult,
  TeacherInfo,
} from '../types.ts';
import { BotanicalImage, ButterflyAccent } from './BotanicalDecor.tsx';

type PortalStage = 'entry' | 'reading' | 'review' | 'submitted';
type RecordingState = 'idle' | 'recording' | 'paused' | 'analyzing';

function formatSeconds(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('تعذر قراءة التسجيل الصوتي.'));
      }
    };
    reader.onerror = () => reject(new Error('تعذر معالجة التسجيل الصوتي.'));
    reader.readAsDataURL(blob);
  });
}

function errorTypeLabel(type: string): string {
  switch (type) {
    case 'omission':
      return 'كلمة محذوفة';
    case 'substitution':
      return 'كلمة مبدلة';
    case 'addition':
      return 'كلمة مضافة';
    default:
      return 'نطق غير دقيق';
  }
}

export const StudentReadingPortal: React.FC = () => {
  const [stage, setStage] = useState<PortalStage>('entry');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<StudentSearchResult[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [supabaseConfigured, setSupabaseConfigured] = useState(true);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [selectedStudent, setSelectedStudent] = useState<StudentSearchResult | null>(null);

  const [loadingPassages, setLoadingPassages] = useState(true);
  const [passageError, setPassageError] = useState('');

  const [passages, setPassages] = useState<ReadingPassage[]>([]);
  const [teachers, setTeachers] = useState<TeacherInfo[]>([]);
  const [selectedTeacherId, setSelectedTeacherId] = useState('');
  const [selectedPassage, setSelectedPassage] = useState<ReadingPassage | null>(null);

  const [recordingState, setRecordingState] = useState<RecordingState>('idle');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [micError, setMicError] = useState('');
  const [micErrorDetails, setMicErrorDetails] = useState('');
  const [micBlockedInIframe, setMicBlockedInIframe] = useState(false);
  const [audioBars, setAudioBars] = useState<number[]>(() => Array(18).fill(14));
  const [recordedAudioUrl, setRecordedAudioUrl] = useState<string | null>(null);

  const [analysis, setAnalysis] = useState<ReadingAnalysisResult | null>(null);
  const [submittingResult, setSubmittingResult] = useState(false);
  const [submitMessage, setSubmitMessage] = useState('');

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const pcmChunksRef = useRef<Float32Array[]>([]);
  const wavProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const wavSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const usingWavFallbackRef = useRef<boolean>(false);
  const wavPausedRef = useRef<boolean>(false);
  const wavSampleRateRef = useRef<number>(16000);
  const lastAudioBlobRef = useRef<{ blob: Blob; mimeType: string } | null>(null);
  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const durationRef = useRef<number>(0);
  const searchAbortRef = useRef<AbortController | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const encodeWavBlob = (chunks: Float32Array[], sampleRate: number): Blob => {
    const totalLength = chunks.reduce((sum, arr) => sum + arr.length, 0);
    const buffer = new ArrayBuffer(44 + totalLength * 2);
    const view = new DataView(buffer);
    const writeString = (offset: number, str: string) => {
      for (let i = 0; i < str.length; i++) {
        view.setUint8(offset + i, str.charCodeAt(i));
      }
    };
    writeString(0, 'RIFF');
    view.setUint32(4, 36 + totalLength * 2, true);
    writeString(8, 'WAVE');
    writeString(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeString(36, 'data');
    view.setUint32(40, totalLength * 2, true);

    let offset = 44;
    for (const chunk of chunks) {
      for (let i = 0; i < chunk.length; i++) {
        const sample = Math.max(-1, Math.min(1, chunk[i]));
        view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
        offset += 2;
      }
    }
    return new Blob([buffer], { type: 'audio/wav' });
  };

  const cleanupMedia = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (wavProcessorRef.current) {
      try {
        wavProcessorRef.current.disconnect();
      } catch {
        // Ignore disconnect errors
      }
      wavProcessorRef.current = null;
    }
    if (wavSourceRef.current) {
      try {
        wavSourceRef.current.disconnect();
      } catch {
        // Ignore disconnect errors
      }
      wavSourceRef.current = null;
    }
    usingWavFallbackRef.current = false;
    wavPausedRef.current = false;
    pcmChunksRef.current = [];
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // Ignore if already stopped
      }
    }
    mediaRecorderRef.current = null;
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
    if (audioContextRef.current) {
      audioContextRef.current.close().catch(() => undefined);
      audioContextRef.current = null;
    }
    analyserRef.current = null;
    setAudioBars(Array(18).fill(14));
  };

  const loadPassages = async () => {
    setLoadingPassages(true);
    setPassageError('');
    try {
      const res = await fetch('/api/passages/active');
      const data = await res.json();
      if (typeof data.supabaseConfigured === 'boolean') {
        setSupabaseConfigured(data.supabaseConfigured);
      }
      if (!res.ok) {
        setPassageError(data.error || 'تعذر تحميل نصوص القراءة من قاعدة البيانات Supabase.');
        return;
      }
      const list = (data.passages ?? []) as ReadingPassage[];
      const teacherList = (data.teachers ?? []) as TeacherInfo[];
      setPassages(list);
      setTeachers(teacherList);
      setSelectedTeacherId((prev) => prev || teacherList[0]?.id || '');
      setSelectedPassage(data.activePassage ?? list[0] ?? null);
    } catch {
      setPassageError('تعذر الاتصال بالخادم لتحميل نصوص القراءة.');
    } finally {
      setLoadingPassages(false);
    }
  };

  useEffect(() => {
    loadPassages();
    return () => {
      cleanupMedia();
      if (searchAbortRef.current) {
        searchAbortRef.current.abort();
      }
      if (recordedAudioUrl) {
        URL.revokeObjectURL(recordedAudioUrl);
      }
    };
  }, []);

  useEffect(() => {
    if (stage !== 'entry') return;
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      if (searchAbortRef.current) {
        searchAbortRef.current.abort();
        searchAbortRef.current = null;
      }
      setSearchResults([]);
      setSearchError('');
      setSearchLoading(false);
      setActiveIndex(-1);
      return;
    }

    setSearchLoading(true);
    setSearchError('');

    const debounceId = window.setTimeout(async () => {
      if (searchAbortRef.current) {
        searchAbortRef.current.abort();
      }
      const controller = new AbortController();
      searchAbortRef.current = controller;

      try {
        const res = await fetch(`/api/students/search?q=${encodeURIComponent(trimmed)}`, {
          signal: controller.signal,
        });
        const data = await res.json();
        if (controller.signal.aborted) return;

        if (typeof data.supabaseConfigured === 'boolean') {
          setSupabaseConfigured(data.supabaseConfigured);
        }

        if (!res.ok) {
          setSearchResults([]);
          setSearchError(data.error || 'تعذر البحث في قائمة الطالبات حالياً.');
          setActiveIndex(-1);
          return;
        }

        const list = (data.students ?? []) as StudentSearchResult[];
        setSearchResults(list);
        setActiveIndex(list.length > 0 ? 0 : -1);
      } catch (err: unknown) {
        if (err instanceof Error && err.name === 'AbortError') return;
        setSearchResults([]);
        setSearchError('تعذر الاتصال بالخادم للبحث عن الأسماء.');
        setActiveIndex(-1);
      } finally {
        if (!controller.signal.aborted) {
          setSearchLoading(false);
        }
      }
    }, 200);

    return () => {
      window.clearTimeout(debounceId);
    };
  }, [searchQuery, stage]);

  const handleSelectStudent = (student: StudentSearchResult) => {
    setSelectedStudent(student);
    if (student.teacherId) {
      setSelectedTeacherId(student.teacherId);
    }
    setDropdownOpen(false);
    setSearchError('');
    setMicError('');
    setMicErrorDetails('');
    setActiveIndex(-1);
    setStage('reading');
    loadPassages();
  };

  const handleSwitchStudent = () => {
    cleanupMedia();
    if (recordedAudioUrl) {
      URL.revokeObjectURL(recordedAudioUrl);
      setRecordedAudioUrl(null);
    }
    lastAudioBlobRef.current = null;
    setAnalysis(null);
    setElapsedSeconds(0);
    durationRef.current = 0;
    setMicError('');
    setMicErrorDetails('');
    setSubmitMessage('');
    setRecordingState('idle');
    setSelectedStudent(null);
    setSearchQuery('');
    setSearchResults([]);
    setSearchError('');
    setDropdownOpen(false);
    setActiveIndex(-1);
    setStage('entry');
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!dropdownOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      if (searchQuery.trim()) {
        setDropdownOpen(true);
      }
      return;
    }

    if (e.key === 'ArrowDown') {
      if (searchResults.length === 0) return;
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % searchResults.length);
    } else if (e.key === 'ArrowUp') {
      if (searchResults.length === 0) return;
      e.preventDefault();
      setActiveIndex((prev) => (prev <= 0 ? searchResults.length - 1 : prev - 1));
    } else if (e.key === 'Enter') {
      if (dropdownOpen && activeIndex >= 0 && searchResults[activeIndex]) {
        e.preventDefault();
        handleSelectStudent(searchResults[activeIndex]);
      }
    } else if (e.key === 'Escape') {
      setDropdownOpen(false);
    }
  };

  const startTimer = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
    }
    timerRef.current = window.setInterval(() => {
      durationRef.current += 1;
      setElapsedSeconds(durationRef.current);
    }, 1000);
  };

  const stopTimer = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  const startVisualizer = (stream: MediaStream) => {
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      source.connect(analyser);
      audioContextRef.current = ctx;
      analyserRef.current = analyser;

      const data = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        if (!analyserRef.current) return;
        analyserRef.current.getByteFrequencyData(data);
        const bars = Array.from({ length: 18 }, (_, i) => {
          const val = data[i % data.length] ?? 0;
          return Math.max(12, Math.min(100, Math.round((val / 255) * 100)));
        });
        setAudioBars(bars);
        rafRef.current = window.requestAnimationFrame(tick);
      };
      rafRef.current = window.requestAnimationFrame(tick);
    } catch {
      // Visualizer optional if AudioContext restricted
    }
  };

  const analyzeAudioBlob = async (blob: Blob, mimeType: string, activeDuration: number) => {
    if (!selectedPassage) return;
    setRecordingState('analyzing');
    setMicError('');
    setMicErrorDetails('');
    setMicBlockedInIframe(false);

    if (recordedAudioUrl) {
      URL.revokeObjectURL(recordedAudioUrl);
    }
    const url = URL.createObjectURL(blob);
    setRecordedAudioUrl(url);
    const effectiveMimeType = (mimeType || blob.type || 'audio/webm').split(';')[0].trim() || 'audio/webm';
    lastAudioBlobRef.current = { blob, mimeType: effectiveMimeType };

    try {
      const rawDataUrl = await blobToBase64(blob);
      const audioBase64 = (
        rawDataUrl.startsWith('data:') && rawDataUrl.includes(',')
          ? rawDataUrl.slice(rawDataUrl.indexOf(',') + 1)
          : rawDataUrl
      )
        .replace(/\s+/g, '')
        .trim();
      const res = await fetch('/api/reading/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          passageId: selectedPassage.id,
          passageText: selectedPassage.text,
          durationSeconds: Math.max(1, Math.round(activeDuration)),
          audioBase64,
          mimeType: effectiveMimeType,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setMicError(data.error || 'تعذر تحليل التسجيل، يرجى المحاولة مرة أخرى.');
        setMicErrorDetails(typeof data.details === 'string' ? data.details : '');
        setRecordingState('idle');
        return;
      }
      setAnalysis(data as ReadingAnalysisResult);
      setRecordingState('idle');
      setStage('review');
    } catch (err: unknown) {
      setMicError('حدث خطأ في الاتصال أثناء تحليل القراءة، حاولي مجدداً.');
      setMicErrorDetails(err instanceof Error ? err.message : String(err));
      setRecordingState('idle');
    }
  };

  const requestMicrophoneStream = async (): Promise<MediaStream> => {
    const legacyNavigator = navigator as Navigator & {
      getUserMedia?: (
        constraints: MediaStreamConstraints,
        onSuccess: (stream: MediaStream) => void,
        onError: (err: unknown) => void,
      ) => void;
      webkitGetUserMedia?: (
        constraints: MediaStreamConstraints,
        onSuccess: (stream: MediaStream) => void,
        onError: (err: unknown) => void,
      ) => void;
    };

    if (navigator.mediaDevices?.getUserMedia) {
      try {
        return await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
      } catch (err: unknown) {
        const name = err instanceof Error ? err.name : '';
        if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
          return await navigator.mediaDevices.getUserMedia({ audio: true });
        }
        throw err;
      }
    }

    const legacyGetUserMedia = legacyNavigator.getUserMedia || legacyNavigator.webkitGetUserMedia;
    if (legacyGetUserMedia) {
      return await new Promise<MediaStream>((resolve, reject) => {
        legacyGetUserMedia.call(navigator, { audio: true }, resolve, reject);
      });
    }

    throw new Error('UNSUPPORTED_MIC_API');
  };

  const handleStartRecording = async () => {
    setMicError('');
    setMicErrorDetails('');
    setMicBlockedInIframe(false);

    if (navigator.permissions?.query) {
      try {
        const status = await navigator.permissions.query({ name: 'microphone' as PermissionName });
        if (status.state === 'denied' && window.self !== window.top) {
          setMicBlockedInIframe(true);
          setMicError(
            'المتصفح سمح بالميكروفون في النطاق الرئيسي، لكن نافذة المعاينة المدمجة تمنع تمرير الإذن حالياً. افتحي المنصة في تبويب مستقل أو حدّثي الصفحة بالكامل (F5).',
          );
          return;
        }
      } catch {
        // Ignore browsers that do not support querying microphone permission
      }
    }

    let stream: MediaStream;
    try {
      if (recordedAudioUrl) {
        URL.revokeObjectURL(recordedAudioUrl);
        setRecordedAudioUrl(null);
      }
      stream = await requestMicrophoneStream();
    } catch (err: unknown) {
      const errName = err instanceof Error ? err.name : '';
      const errMsg = err instanceof Error ? err.message : '';

      if (errMsg === 'UNSUPPORTED_MIC_API') {
        setMicError('متصفحكِ الحالي لا يدعم الوصول المباشر للميكروفون في هذا السياق.');
        if (window.self !== window.top) {
          setMicBlockedInIframe(true);
        }
        return;
      }

      const isPermissionBlock =
        errName === 'NotAllowedError' ||
        errName === 'PermissionDeniedError' ||
        errName === 'SecurityError' ||
        /permission|policy|denied/i.test(errMsg);

      if (isPermissionBlock) {
        const inIframe = window.self !== window.top;
        if (inIframe) {
          setMicBlockedInIframe(true);
          setMicError(
            'تم حظر وصول الميكروفون داخل إطار المعاينة المدمج. افتحي المنصة في تبويب مستقل بالزر أدناه أو حدّثي الصفحة بالكامل (F5) لتفعيل الإذن.',
          );
        } else {
          setMicError(
            'تم رفض الوصول إلى الميكروفون من إعدادات المتصفح لهذا الموقع. اضغطي على أيقونة الإعدادات بجانب شريط العنوان وفعّلي الميكروفون ثم أعيدي المحاولة.',
          );
        }
      } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
        setMicError('لم يتم العثور على ميكروفون متصل بالجهاز.');
      } else if (errName === 'NotReadableError' || errName === 'TrackStartError') {
        setMicError('الميكروفون مستخدم حالياً من تطبيق آخر، أغلقي التطبيق الآخر ثم حاولي مجدداً.');
      } else {
        setMicError(`تعذر تشغيل الميكروفون (${errName || 'خطأ غير متوقع'}).`);
      }
      return;
    }

    mediaStreamRef.current = stream;
    durationRef.current = 0;
    setElapsedSeconds(0);

    try {
      if (typeof MediaRecorder === 'undefined') {
        throw new Error('MediaRecorder_UNSUPPORTED');
      }

      const preferredTypes = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/mp4',
        'audio/ogg;codecs=opus',
        'audio/ogg',
      ];
      const chosenType =
        typeof MediaRecorder.isTypeSupported === 'function'
          ? preferredTypes.find((t) => MediaRecorder.isTypeSupported(t))
          : undefined;

      let recorder: MediaRecorder;
      try {
        recorder = chosenType ? new MediaRecorder(stream, { mimeType: chosenType }) : new MediaRecorder(stream);
      } catch {
        recorder = new MediaRecorder(stream);
      }

      audioChunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) {
          audioChunksRef.current.push(ev.data);
        }
      };

      usingWavFallbackRef.current = false;
      mediaRecorderRef.current = recorder;
      recorder.start(250);
      setRecordingState('recording');
      startTimer();
      startVisualizer(stream);
    } catch {
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const ctx = new AudioCtx();
        if (ctx.state === 'suspended') {
          await ctx.resume();
        }
        const source = ctx.createMediaStreamSource(stream);
        const processor = ctx.createScriptProcessor(4096, 1, 1);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 64;

        pcmChunksRef.current = [];
        wavPausedRef.current = false;
        wavSampleRateRef.current = ctx.sampleRate || 16000;
        usingWavFallbackRef.current = true;

        processor.onaudioprocess = (ev) => {
          if (wavPausedRef.current) return;
          const channelData = ev.inputBuffer.getChannelData(0);
          pcmChunksRef.current.push(new Float32Array(channelData));
        };

        source.connect(analyser);
        source.connect(processor);
        processor.connect(ctx.destination);

        audioContextRef.current = ctx;
        analyserRef.current = analyser;
        wavSourceRef.current = source;
        wavProcessorRef.current = processor;

        const data = new Uint8Array(analyser.frequencyBinCount);
        const tick = () => {
          if (!analyserRef.current) return;
          analyserRef.current.getByteFrequencyData(data);
          const bars = Array.from({ length: 18 }, (_, i) => {
            const val = data[i % data.length] ?? 0;
            return Math.max(12, Math.min(100, Math.round((val / 255) * 100)));
          });
          setAudioBars(bars);
          rafRef.current = window.requestAnimationFrame(tick);
        };
        rafRef.current = window.requestAnimationFrame(tick);

        setRecordingState('recording');
        startTimer();
      } catch {
        stream.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;
        setMicError('تعذر بدء تسجيل الصوت عبر الميكروفون في هذا المتصفح.');
      }
    }
  };

  const handlePauseRecording = () => {
    if (recordingState !== 'recording') return;

    if (usingWavFallbackRef.current) {
      wavPausedRef.current = true;
    } else {
      const recorder = mediaRecorderRef.current;
      if (!recorder) return;
      try {
        if (typeof recorder.pause === 'function' && recorder.state === 'recording') {
          recorder.pause();
        } else if (mediaStreamRef.current) {
          mediaStreamRef.current.getAudioTracks().forEach((t) => {
            t.enabled = false;
          });
        }
      } catch {
        if (mediaStreamRef.current) {
          mediaStreamRef.current.getAudioTracks().forEach((t) => {
            t.enabled = false;
          });
        }
      }
    }

    stopTimer();
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    setAudioBars(Array(18).fill(14));
    setRecordingState('paused');
  };

  const handleResumeRecording = () => {
    if (recordingState !== 'paused') return;

    if (usingWavFallbackRef.current) {
      wavPausedRef.current = false;
      if (analyserRef.current) {
        const data = new Uint8Array(analyserRef.current.frequencyBinCount);
        const tick = () => {
          if (!analyserRef.current) return;
          analyserRef.current.getByteFrequencyData(data);
          const bars = Array.from({ length: 18 }, (_, i) => {
            const val = data[i % data.length] ?? 0;
            return Math.max(12, Math.min(100, Math.round((val / 255) * 100)));
          });
          setAudioBars(bars);
          rafRef.current = window.requestAnimationFrame(tick);
        };
        rafRef.current = window.requestAnimationFrame(tick);
      }
    } else {
      const recorder = mediaRecorderRef.current;
      if (!recorder) return;
      try {
        if (typeof recorder.resume === 'function' && recorder.state === 'paused') {
          recorder.resume();
        }
        if (mediaStreamRef.current) {
          mediaStreamRef.current.getAudioTracks().forEach((t) => {
            t.enabled = true;
          });
        }
      } catch {
        if (mediaStreamRef.current) {
          mediaStreamRef.current.getAudioTracks().forEach((t) => {
            t.enabled = true;
          });
        }
      }
      if (mediaStreamRef.current) {
        startVisualizer(mediaStreamRef.current);
      }
    }

    startTimer();
    setRecordingState('recording');
  };

  const handleFinishRecording = async () => {
    if (!selectedPassage) return;

    if (usingWavFallbackRef.current) {
      stopTimer();
      setRecordingState('analyzing');
      const activeDuration = Math.max(1, durationRef.current);
      const blob = encodeWavBlob(pcmChunksRef.current, wavSampleRateRef.current);
      cleanupMedia();
      await analyzeAudioBlob(blob, 'audio/wav', activeDuration);
      return;
    }

    const recorder = mediaRecorderRef.current;
    if (!recorder) return;

    stopTimer();
    setRecordingState('analyzing');

    recorder.onstop = async () => {
      const mimeType = recorder.mimeType || 'audio/webm';
      const blob = new Blob(audioChunksRef.current, { type: mimeType });
      const activeDuration = Math.max(1, durationRef.current);

      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;
      }
      if (audioContextRef.current) {
        audioContextRef.current.close().catch(() => undefined);
        audioContextRef.current = null;
      }
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      analyserRef.current = null;
      setAudioBars(Array(18).fill(14));

      await analyzeAudioBlob(blob, mimeType, activeDuration);
    };

    if (recorder.state !== 'inactive') {
      recorder.stop();
    }
  };

  const handleRetryReading = () => {
    cleanupMedia();
    if (recordedAudioUrl) {
      URL.revokeObjectURL(recordedAudioUrl);
      setRecordedAudioUrl(null);
    }
    lastAudioBlobRef.current = null;
    setAnalysis(null);
    setElapsedSeconds(0);
    durationRef.current = 0;
    setMicError('');
    setMicErrorDetails('');
    setSubmitMessage('');
    setRecordingState('idle');
    setStage('reading');
  };

  const handleSubmitToTeacher = async () => {
    if (!selectedPassage || !analysis) return;
    setSubmittingResult(true);
    setMicError('');
    setMicErrorDetails('');
    try {
      let audioBase64: string | undefined;
      let mimeType: string | undefined;
      if (lastAudioBlobRef.current) {
        const rawDataUrl = await blobToBase64(lastAudioBlobRef.current.blob);
        audioBase64 = (
          rawDataUrl.startsWith('data:') && rawDataUrl.includes(',')
            ? rawDataUrl.slice(rawDataUrl.indexOf(',') + 1)
            : rawDataUrl
        )
          .replace(/\s+/g, '')
          .trim();
        mimeType = lastAudioBlobRef.current.mimeType;
      }

      const res = await fetch('/api/reading/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          studentId: selectedStudent?.id,
          studentName: selectedStudent?.name || '',
          teacherId: selectedStudent?.teacherId || selectedTeacherId || undefined,
          passageId: selectedPassage.id,
          passageTitle: selectedPassage.title,
          passageText: selectedPassage.text,
          audioBase64,
          mimeType,
          ...analysis,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setMicError(data.error || 'تعذر إرسال النتيجة، حاولي مرة أخرى.');
        setMicErrorDetails(typeof data.details === 'string' ? data.details : '');
        return;
      }
      setSubmitMessage(data.message || 'تم إرسال نتيجتكِ إلى لوحة المعلمة بنجاح.');
      setStage('submitted');
    } catch (err: unknown) {
      setMicError('تعذر الاتصال بالخادم أثناء إرسال النتيجة.');
      setMicErrorDetails(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmittingResult(false);
    }
  };

  if (stage === 'entry') {
    const showDropdown = dropdownOpen && searchQuery.trim().length > 0;
    const listboxId = 'student-search-suggestions';

    return (
      <section className="max-w-3xl mx-auto py-4 sm:py-8">
        <div className="bg-[#F5F1FA] border border-[#D4C8E8] rounded-3xl overflow-hidden grid grid-cols-1 md:grid-cols-[1.25fr_0.75fr]">
          <div className="p-6 sm:p-10 space-y-6 flex flex-col justify-center">
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-xs text-[#654597]">
                <BookOpen className="w-4 h-4" />
                <span>بوابة القراءة</span>
              </div>
              <h2 className="font-editorial text-3xl sm:text-4xl font-bold text-[#261C3D]">
                اكتبي اسمكِ للبدء
              </h2>
              <p className="text-sm text-[#4D406B] leading-relaxed">
                ابدئي بكتابة حروف من اسمكِ لتظهر لكِ قائمة الأسماء المسجلة، ثم اختاري اسمكِ للانتقال إلى نص القراءة.
              </p>
            </div>

            {!supabaseConfigured && (
              <div
                role="alert"
                className="flex items-start gap-2.5 p-3.5 rounded-xl bg-[#F5EBD6] border border-[#E2CFA3] text-[#6B4F14] text-xs leading-relaxed"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  لم يكتمل ربط قاعدة البيانات بعد. بمجرد ضبط إعدادات Supabase في الخادم ستظهر قائمة أسماء الطالبات هنا تلقائياً.
                </span>
              </div>
            )}

            <div className="relative">
              <label htmlFor="student-entry-search" className="sr-only">
                اكتبي اسمكِ للبدء
              </label>
              <div className="relative flex items-center">
                <Search className="w-5 h-5 text-[#654597] absolute right-4 pointer-events-none" />
                <input
                  ref={searchInputRef}
                  id="student-entry-search"
                  type="text"
                  role="combobox"
                  aria-expanded={showDropdown}
                  aria-controls={listboxId}
                  aria-autocomplete="list"
                  aria-activedescendant={
                    showDropdown && activeIndex >= 0 && searchResults[activeIndex]
                      ? `student-option-${searchResults[activeIndex].id}`
                      : undefined
                  }
                  autoComplete="off"
                  autoFocus
                  value={searchQuery}
                  onFocus={() => {
                    if (searchQuery.trim()) setDropdownOpen(true);
                  }}
                  onBlur={() => {
                    window.setTimeout(() => setDropdownOpen(false), 120);
                  }}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setDropdownOpen(true);
                  }}
                  onKeyDown={handleSearchKeyDown}
                  placeholder="اكتبي اسمكِ هنا..."
                  className="w-full pr-12 pl-11 py-4 rounded-2xl bg-[#EFEAF7] border border-[#CBBCE2] text-base text-[#261C3D] placeholder:text-[#7D6E9B] focus:outline-none focus:ring-2 focus:ring-[#654597] focus:border-[#654597] transition-shadow"
                />

                {searchLoading ? (
                  <Loader2 className="w-4 h-4 text-[#654597] animate-spin absolute left-4 pointer-events-none" />
                ) : searchQuery ? (
                  <button
                    type="button"
                    aria-label="مسح البحث"
                    onClick={() => {
                      setSearchQuery('');
                      setSearchResults([]);
                      setSearchError('');
                      setDropdownOpen(false);
                      searchInputRef.current?.focus();
                    }}
                    className="absolute left-3.5 p-1 rounded-lg text-[#6C5E8A] hover:text-[#261C3D] hover:bg-[#E5DDF2] cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                ) : null}
              </div>

              {showDropdown && (
                <div
                  id={listboxId}
                  role="listbox"
                  className="mt-2 rounded-2xl bg-[#EFEAF7] border border-[#CBBCE2] overflow-hidden shadow-[0_10px_28px_-10px_rgba(38,28,61,0.18)] max-h-64 overflow-y-auto"
                >
                  {searchLoading && searchResults.length === 0 ? (
                    <div className="px-4 py-4 text-sm text-[#4D406B] flex items-center gap-2.5">
                      <Loader2 className="w-4 h-4 animate-spin text-[#654597]" />
                      <span>جاري البحث عن اسمكِ...</span>
                    </div>
                  ) : searchError ? (
                    <div className="px-4 py-4 text-sm text-[#7D2943] flex items-start gap-2.5">
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>{searchError}</span>
                    </div>
                  ) : searchResults.length === 0 ? (
                    <div className="px-4 py-4 text-sm text-[#4D406B] leading-relaxed">
                      لم يتم العثور على اسم مطابق. تأكدي من كتابة الحروف أو راجعي معلمتكِ لإضافة اسمكِ.
                    </div>
                  ) : (
                    <ul className="divide-y divide-[#DFD5EE]">
                      {searchResults.map((student, idx) => {
                        const isActive = idx === activeIndex;
                        return (
                          <li
                            key={student.id}
                            id={`student-option-${student.id}`}
                            role="option"
                            aria-selected={isActive}
                            onMouseEnter={() => setActiveIndex(idx)}
                            onMouseDown={(e) => {
                              e.preventDefault();
                              handleSelectStudent(student);
                            }}
                            className={`px-4 py-3.5 flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                              isActive ? 'bg-[#E5DDF2]' : 'hover:bg-[#E8E1F4]'
                            }`}
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <User className="w-4 h-4 text-[#654597] shrink-0" />
                              <span className="font-editorial text-lg font-bold text-[#261C3D] truncate">
                                {student.name}
                              </span>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              {student.teacherName && (
                                <span className="text-xs text-[#6C5E8A]">{student.teacherName}</span>
                              )}
                              <ArrowLeft className="w-4 h-4 text-[#654597]" />
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}
            </div>

            <p className="text-xs text-[#6C5E8A]">
              يمكنكِ الكتابة بحرية دون قلق من الهمزات أو التاء المربوطة والهاء.
            </p>
          </div>

          <div className="hidden md:flex relative bg-[#E5DDF2] border-r border-[#D4C8E8] items-center justify-center overflow-hidden min-h-[300px]">
            <BotanicalImage
              src="/src/assets/images/butterfly_botanical_emblem_1795576721733.jpg"
              alt="زخرفة فراشة وزهور هادئة"
              className="w-full h-full object-cover opacity-90"
            />
            <ButterflyAccent className="w-12 h-12 absolute bottom-4 left-4 opacity-80 pointer-events-none" />
          </div>
        </div>
      </section>
    );
  }

  if (stage === 'reading') {
    if (loadingPassages) {
      return (
        <section className="bg-[#F5F1FA] border border-[#D4C8E8] rounded-2xl p-8 text-center text-sm text-[#4D406B]">
          جاري تجهيز نموذج القراءة...
        </section>
      );
    }

    if (passageError || !selectedPassage) {
      return (
        <section className="bg-[#F5F1FA] border border-[#D4C8E8] rounded-2xl p-8 text-center space-y-4">
          <p className="text-sm text-[#7D2943]">{passageError || 'لا توجد نصوص قراءة متاحة حالياً.'}</p>
          <button
            type="button"
            onClick={loadPassages}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#654597] hover:bg-[#533680] text-[#F7F4FC] text-sm font-medium cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" />
            <span>إعادة المحاولة</span>
          </button>
        </section>
      );
    }

    return (
      <section className="space-y-6">
        <div className="bg-[#F5F1FA] border border-[#D4C8E8] rounded-2xl p-5 sm:p-7">
          <div className="flex flex-wrap items-center justify-between gap-4 pb-5 border-b border-[#D4C8E8]">
            <div className="flex items-center gap-4">
              <div className="hidden sm:block w-14 h-14 rounded-xl overflow-hidden border border-[#D4C8E8] bg-[#E5DDF2] shrink-0 relative">
                <BotanicalImage
                  src="/src/assets/images/butterfly_botanical_emblem_1795576721733.jpg"
                  alt="زخرفة طبيعية هادئة"
                  className="w-full h-full object-cover"
                />
              </div>
              <div>
                <div className="flex items-center gap-2 text-xs text-[#4D406B] mb-1">
                  <BookOpen className="w-3.5 h-3.5 text-[#654597]" />
                  <span>بوابة القراءة · حفظ مباشر في قاعدة البيانات</span>
                </div>
                <h2 className="font-editorial text-2xl sm:text-3xl font-bold text-[#261C3D]">
                  {selectedPassage.title}
                </h2>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {selectedStudent && (
                <div className="flex items-center gap-3 px-4 py-2 rounded-xl bg-[#EFEAF7] border border-[#D4C8E8]">
                  <User className="w-4 h-4 text-[#654597] shrink-0" />
                  <div className="text-sm leading-tight">
                    <span className="text-[#4D406B]">مرحباً يا </span>
                    <strong className="font-semibold text-[#261C3D]">{selectedStudent.name}</strong>
                    {selectedStudent.teacherName && (
                      <span className="text-xs text-[#6C5E8A] mr-2">· {selectedStudent.teacherName}</span>
                    )}
                  </div>
                  {recordingState === 'idle' && (
                    <button
                      type="button"
                      onClick={handleSwitchStudent}
                      className="text-xs font-medium text-[#654597] hover:text-[#4D3078] underline underline-offset-4 cursor-pointer whitespace-nowrap"
                    >
                      تغيير
                    </button>
                  )}
                </div>
              )}

              {!selectedStudent?.teacherId && teachers.length > 0 && recordingState === 'idle' && (
                <select
                  aria-label="اختيار المعلمة"
                  value={selectedTeacherId}
                  onChange={(e) => setSelectedTeacherId(e.target.value)}
                  className="px-3.5 py-2 rounded-xl bg-[#EFEAF7] border border-[#D4C8E8] text-sm text-[#261C3D] focus:outline-none focus:ring-2 focus:ring-[#654597]"
                >
                  {teachers.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              )}

              {passages.length > 1 && recordingState === 'idle' && (
                <select
                  aria-label="اختيار نص القراءة"
                  value={selectedPassage.id}
                  onChange={(e) => {
                    const next = passages.find((p) => p.id === e.target.value);
                    if (next) setSelectedPassage(next);
                  }}
                  className="px-3.5 py-2 rounded-xl bg-[#EFEAF7] border border-[#D4C8E8] text-sm text-[#261C3D] focus:outline-none focus:ring-2 focus:ring-[#654597]"
                >
                  {passages.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title} ({p.level})
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          <div className="py-7 px-4 sm:px-8 my-5 rounded-2xl bg-[#EFEAF7] border border-[#DFD5EE] relative">
            <ButterflyAccent className="w-8 h-8 absolute top-3 left-4 opacity-70 pointer-events-none hidden sm:block" />
            <p className="font-editorial text-2xl sm:text-[28px] leading-[2.3] text-[#261C3D] text-justify">
              {selectedPassage.text}
            </p>
            <div className="mt-4 pt-3 border-t border-[#E2D9F0] flex items-center gap-3 text-xs text-[#6C5E8A]">
              <span>عدد الكلمات: {selectedPassage.wordCount} كلمة</span>
              <span aria-hidden="true">·</span>
              <span>اقرئي بتأنٍ ووضوح</span>
            </div>
          </div>

          {micError && (
            <div
              role="alert"
              className="mb-5 p-4 rounded-xl bg-[#F1DCE3] border border-[#DFC0CA] text-[#7D2943] text-sm space-y-3"
            >
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
                <div className="space-y-2 min-w-0 flex-1">
                  <span className="block leading-relaxed">{micError}</span>
                  {micErrorDetails && (
                    <pre
                      dir="ltr"
                      className="text-left text-[11px] font-mono bg-[#E9CFD8] border border-[#D4B0BC] text-[#5B1C30] rounded-lg px-3 py-2 overflow-x-auto whitespace-pre-wrap break-all select-text"
                    >
                      {micErrorDetails}
                    </pre>
                  )}
                </div>
              </div>

              {micBlockedInIframe && (
                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <a
                    href={typeof window !== 'undefined' ? window.location.href : '/'}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#654597] hover:bg-[#533680] text-[#F7F4FC] text-xs font-medium transition-colors whitespace-nowrap"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>فتح المنصة في تبويب مستقل لتشغيل الميكروفون</span>
                  </a>
                </div>
              )}
            </div>
          )}

          <div className="bg-[#E5DDF2] border border-[#D4C8E8] rounded-2xl p-5 flex flex-col md:flex-row items-center justify-between gap-6">
            <div className="flex items-center gap-5 w-full md:w-auto justify-center md:justify-start">
              <div className="text-center">
                <div className="text-xs text-[#4D406B] mb-1">الوقت المستغرق</div>
                <div className="font-timer text-2xl font-semibold text-[#261C3D]">
                  {formatSeconds(elapsedSeconds)}
                </div>
              </div>

              <div className="h-10 w-px bg-[#CBBCE2]" aria-hidden="true" />

              <div className="flex items-end gap-1 h-10" aria-hidden="true">
                {audioBars.map((height, idx) => (
                  <span
                    key={idx}
                    className="w-1.5 rounded-sm bg-[#654597] transition-all duration-100"
                    style={{
                      height: `${Math.max(18, height)}%`,
                      opacity: recordingState === 'recording' ? 0.85 : 0.35,
                    }}
                  />
                ))}
              </div>

              <div className="text-xs font-medium text-[#4D406B]">
                {recordingState === 'recording' && 'جاري تسجيل القراءة...'}
                {recordingState === 'paused' && 'التسجيل متوقف مؤقتاً'}
                {recordingState === 'analyzing' && 'جاري تقييم القراءة بالذكاء الاصطناعي...'}
                {recordingState === 'idle' && 'الميكروفون جاهز'}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-3 w-full md:w-auto">
              {recordingState === 'idle' && (
                <button
                  type="button"
                  onClick={handleStartRecording}
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-[#654597] hover:bg-[#533680] text-[#F7F4FC] font-medium text-sm transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Mic className="w-4 h-4" />
                  <span>ابدئي القراءة</span>
                </button>
              )}

              {recordingState === 'recording' && (
                <>
                  <button
                    type="button"
                    onClick={handlePauseRecording}
                    className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-[#F5F1FA] hover:bg-[#EFEAF7] border border-[#CBBCE2] text-[#261C3D] font-medium text-sm transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <Pause className="w-4 h-4" />
                    <span>إيقاف مؤقت</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleFinishRecording}
                    className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-[#436B5D] hover:bg-[#36584C] text-[#F5F9F7] font-medium text-sm transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <Square className="w-4 h-4" />
                    <span>إنهاء القراءة</span>
                  </button>
                </>
              )}

              {recordingState === 'paused' && (
                <>
                  <button
                    type="button"
                    onClick={handleResumeRecording}
                    className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-[#654597] hover:bg-[#533680] text-[#F7F4FC] font-medium text-sm transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <Play className="w-4 h-4" />
                    <span>استمرار</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleFinishRecording}
                    className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-[#436B5D] hover:bg-[#36584C] text-[#F5F9F7] font-medium text-sm transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <Square className="w-4 h-4" />
                    <span>إنهاء القراءة</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleRetryReading}
                    className="inline-flex items-center gap-2 px-4 py-3 rounded-xl border border-[#CBBCE2] bg-[#F5F1FA] hover:bg-[#EFEAF7] text-[#4D406B] text-sm transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <RotateCcw className="w-4 h-4" />
                    <span>إعادة</span>
                  </button>
                </>
              )}

              {recordingState === 'analyzing' && (
                <div className="px-5 py-3 rounded-xl bg-[#F5F1FA] border border-[#CBBCE2] text-sm font-medium text-[#4D406B]">
                  يرجى الانتظار قليلاً ريثما يراجع الذكاء الاصطناعي قراءتكِ...
                </div>
              )}
            </div>
          </div>
        </div>
      </section>
    );
  }

  if (stage === 'review' && selectedPassage && analysis) {
    const displayLabel = selectedStudent?.name || 'طالبة';
    return (
      <section className="bg-[#F5F1FA] border border-[#D4C8E8] rounded-2xl p-6 sm:p-8 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-5 border-b border-[#D4C8E8]">
          <div>
            <div className="flex items-center gap-2 text-xs text-[#4D406B] mb-1">
              <span>{displayLabel}</span>
              <span aria-hidden="true">·</span>
              <span>{selectedPassage.title}</span>
            </div>
            <h2 className="font-editorial text-2xl sm:text-3xl font-bold text-[#261C3D]">
              نتيجة قراءتكِ ومراجعتها
            </h2>
          </div>

          <div className="flex items-center gap-5 text-sm text-[#4D406B]">
            <div>
              <span>الوقت: </span>
              <strong className="font-timer text-[#261C3D]">{formatSeconds(analysis.durationSeconds)}</strong>
            </div>
            <span aria-hidden="true">·</span>
            <div>
              <span>الدقة: </span>
              <strong className="font-timer text-[#261C3D]">{analysis.accuracyPercent}%</strong>
            </div>
            <span aria-hidden="true">·</span>
            <div>
              <span>الأخطاء: </span>
              <strong className="font-timer text-[#261C3D]">{analysis.errorCount}</strong>
            </div>
            <span aria-hidden="true">·</span>
            <div>
              <span>السرعة: </span>
              <strong className="font-timer text-[#261C3D]">{analysis.wordsPerMinute} كلمة/د</strong>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="p-5 rounded-2xl bg-[#EFEAF7] border border-[#DFD5EE] space-y-4">
            <h3 className="text-base font-semibold text-[#261C3D]">التقييم العام وما تحتاجين إليه</h3>
            <p className="text-sm text-[#261C3D] leading-relaxed">{analysis.aiAssessment}</p>
            <div className="pt-3 border-t border-[#DFD5EE]">
              <div className="text-xs font-medium text-[#4D406B] mb-1">نقاط التركيز المقترحة:</div>
              <p className="text-sm text-[#4D406B] leading-relaxed">{analysis.aiNeeds}</p>
            </div>
            {analysis.focusWords.length > 0 && (
              <div className="pt-3 border-t border-[#DFD5EE]">
                <div className="text-xs font-medium text-[#4D406B] mb-2">كلمات تحتاج إلى تدريب إضافي:</div>
                <div className="flex flex-wrap gap-x-4 gap-y-2 text-base font-editorial font-bold text-[#654597]">
                  {analysis.focusWords.map((word) => (
                    <span key={word} className="underline decoration-[#C4B2E3] underline-offset-4">
                      {word}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="p-5 rounded-2xl bg-[#EFEAF7] border border-[#DFD5EE] space-y-4">
            <h3 className="text-base font-semibold text-[#261C3D]">تفاصيل الكلمات والأخطاء المرصودة</h3>
            {analysis.errors.length === 0 ? (
              <div className="p-4 rounded-xl bg-[#DCE9E2] text-[#2E5245] text-sm flex items-center gap-2.5">
                <CheckCircle2 className="w-5 h-5 shrink-0" />
                <span>ممتاز! لم يتم رصد أخطاء في نطق الكلمات خلال هذه القراءة.</span>
              </div>
            ) : (
              <div className="divide-y divide-[#DFD5EE] max-h-60 overflow-y-auto">
                {analysis.errors.map((err, idx) => (
                  <div key={`${err.expectedWord}-${idx}`} className="py-2.5 text-sm space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-[#261C3D]">
                      <span className="font-editorial font-bold text-base">{err.expectedWord}</span>
                      <span className="text-xs text-[#6C5E8A]">← نطقتِ:</span>
                      <span className="font-editorial text-base text-[#9B3B58]">{err.spokenWord}</span>
                      <span className="text-xs text-[#6C5E8A]">· {errorTypeLabel(err.type)}</span>
                    </div>
                    {err.note && <p className="text-xs text-[#4D406B]">{err.note}</p>}
                  </div>
                ))}
              </div>
            )}

            {recordedAudioUrl && (
              <div className="pt-3 border-t border-[#DFD5EE]">
                <div className="flex items-center gap-2 text-xs text-[#4D406B] mb-2">
                  <Volume2 className="w-4 h-4" />
                  <span>الاستماع إلى تسجيلكِ</span>
                </div>
                <audio controls src={recordedAudioUrl} className="w-full h-10" />
              </div>
            )}
          </div>
        </div>

        {micError && (
          <div
            role="alert"
            className="flex items-start gap-2.5 p-3.5 rounded-xl bg-[#F1DCE3] border border-[#DFC0CA] text-[#7D2943] text-sm"
          >
            <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
            <div className="space-y-2 min-w-0 flex-1">
              <span className="block leading-relaxed">{micError}</span>
              {micErrorDetails && (
                <pre
                  dir="ltr"
                  className="text-left text-[11px] font-mono bg-[#E9CFD8] border border-[#D4B0BC] text-[#5B1C30] rounded-lg px-3 py-2 overflow-x-auto whitespace-pre-wrap break-all select-text"
                >
                  {micErrorDetails}
                </pre>
              )}
            </div>
          </div>
        )}

        <div className="pt-2 flex flex-wrap items-center justify-between gap-4">
          <button
            type="button"
            onClick={handleRetryReading}
            disabled={submittingResult}
            className="inline-flex items-center gap-2 px-6 py-3 rounded-xl border border-[#CBBCE2] bg-[#EFEAF7] hover:bg-[#E5DDF2] text-[#261C3D] font-medium text-sm transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <RotateCcw className="w-4 h-4" />
            <span>إعادة القراءة مرة أخرى</span>
          </button>

          <button
            type="button"
            onClick={handleSubmitToTeacher}
            disabled={submittingResult}
            className="inline-flex items-center gap-2 px-7 py-3 rounded-xl bg-[#436B5D] hover:bg-[#36584C] disabled:opacity-60 text-[#F5F9F7] font-medium text-sm transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Send className="w-4 h-4" />
            <span>{submittingResult ? 'جاري الإرسال...' : 'إرسال النتيجة للمعلمة'}</span>
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="bg-[#F5F1FA] border border-[#D4C8E8] rounded-2xl p-8 sm:p-10 text-center space-y-5 max-w-2xl mx-auto">
      <div className="w-14 h-14 mx-auto rounded-2xl bg-[#DCE9E2] text-[#436B5D] flex items-center justify-center">
        <CheckCircle2 className="w-8 h-8" />
      </div>
      <h2 className="font-editorial text-3xl font-bold text-[#261C3D]">
        {selectedStudent?.name ? `أحسنتِ يا ${selectedStudent.name}` : 'أحسنتِ على هذه القراءة'}
      </h2>
      <p className="text-[#4D406B] text-base leading-relaxed">
        {submitMessage || 'تم إرسال نتيجة قراءتكِ إلى لوحة المعلمة بنجاح.'}
      </p>
      <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
        <button
          type="button"
          onClick={handleRetryReading}
          className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-[#654597] hover:bg-[#533680] text-[#F7F4FC] font-medium text-sm transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <RotateCcw className="w-4 h-4" />
          <span>قراءة النص مرة أخرى</span>
        </button>
        <button
          type="button"
          onClick={handleSwitchStudent}
          className="inline-flex items-center gap-2 px-6 py-3 rounded-xl border border-[#CBBCE2] bg-[#EFEAF7] hover:bg-[#E5DDF2] text-[#261C3D] font-medium text-sm transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <User className="w-4 h-4" />
          <span>دخول طالبة أخرى</span>
        </button>
      </div>
    </section>
  );
};
