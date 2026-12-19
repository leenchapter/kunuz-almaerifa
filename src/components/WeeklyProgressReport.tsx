import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  Calendar,
  Minus,
  Sparkles,
} from 'lucide-react';
import type {
  ReadingSubmission,
  StudentLevel,
  StudentWithLatestSubmission,
  WeeklyClassSummary,
} from '../types.ts';

interface WeeklyProgressReportProps {
  token: string;
  students: StudentWithLatestSubmission[];
  submissions: ReadingSubmission[];
}

interface WeekBucket {
  weekKey: string;
  weekStart: Date;
  label: string;
  submissions: ReadingSubmission[];
  avgAccuracy: number;
  avgWpm: number;
  avgErrors: number;
  activeStudentsCount: number;
}

const LEVELS: StudentLevel[] = ['مبتدئة', 'متوسطة', 'متقدمة', 'متميزة'];

function getSundayWeekStart(dateInput: string | Date): Date {
  const d = new Date(dateInput);
  const local = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const day = local.getDay(); // 0 = Sunday
  local.setDate(local.getDate() - day);
  local.setHours(0, 0, 0, 0);
  return local;
}

function toDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatShortArabicDate(d: Date): string {
  try {
    return new Intl.DateTimeFormat('ar-SA', {
      day: 'numeric',
      month: 'short',
    }).format(d);
  } catch {
    return toDateKey(d);
  }
}

function formatWeekLabel(weekStart: Date, currentWeekKey: string): string {
  const key = toDateKey(weekStart);
  const weekEnd = new Date(weekStart);
  weekEnd.setDate(weekEnd.getDate() + 6);
  const rangeText = `${formatShortArabicDate(weekStart)} – ${formatShortArabicDate(weekEnd)}`;
  if (key === currentWeekKey) {
    return `الأسبوع الحالي (${rangeText})`;
  }
  return `أسبوع ${rangeText}`;
}

export const WeeklyProgressReport: React.FC<WeeklyProgressReportProps> = ({
  token,
  students,
  submissions,
}) => {
  const currentWeekKey = useMemo(() => toDateKey(getSundayWeekStart(new Date())), []);

  const weekBuckets = useMemo<WeekBucket[]>(() => {
    const map = new Map<string, { start: Date; subs: ReadingSubmission[] }>();

    for (const sub of submissions) {
      const start = getSundayWeekStart(sub.submittedAt);
      const key = toDateKey(start);
      const existing = map.get(key) ?? { start, subs: [] };
      existing.subs.push(sub);
      map.set(key, existing);
    }

    if (!map.has(currentWeekKey)) {
      map.set(currentWeekKey, {
        start: getSundayWeekStart(new Date()),
        subs: [],
      });
    }

    return Array.from(map.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([weekKey, entry]) => {
        const subs = entry.subs
          .slice()
          .sort((a, b) => new Date(a.submittedAt).getTime() - new Date(b.submittedAt).getTime());
        const count = subs.length;
        const avgAccuracy =
          count > 0 ? Math.round(subs.reduce((s, x) => s + x.accuracyPercent, 0) / count) : 0;
        const avgWpm =
          count > 0 ? Math.round(subs.reduce((s, x) => s + x.wordsPerMinute, 0) / count) : 0;
        const avgErrors =
          count > 0 ? Number((subs.reduce((s, x) => s + x.errorCount, 0) / count).toFixed(1)) : 0;
        const activeStudentsCount = new Set(subs.map((x) => x.studentId)).size;

        return {
          weekKey,
          weekStart: entry.start,
          label: formatWeekLabel(entry.start, currentWeekKey),
          submissions: subs,
          avgAccuracy,
          avgWpm,
          avgErrors,
          activeStudentsCount,
        };
      });
  }, [submissions, currentWeekKey]);

  const [selectedWeekKey, setSelectedWeekKey] = useState<string>(currentWeekKey);
  const [aiSummary, setAiSummary] = useState<WeeklyClassSummary | null>(null);
  const [generatingSummary, setGeneratingSummary] = useState(false);
  const [summaryError, setSummaryError] = useState('');

  const activeWeekIndex = Math.max(
    0,
    weekBuckets.findIndex((b) => b.weekKey === selectedWeekKey),
  );
  const selectedWeek = weekBuckets[activeWeekIndex] ?? weekBuckets[weekBuckets.length - 1];
  const prevWeek = activeWeekIndex > 0 ? weekBuckets[activeWeekIndex - 1] : null;

  const accuracyDelta =
    selectedWeek && prevWeek && selectedWeek.submissions.length > 0 && prevWeek.submissions.length > 0
      ? selectedWeek.avgAccuracy - prevWeek.avgAccuracy
      : null;

  const wpmDelta =
    selectedWeek && prevWeek && selectedWeek.submissions.length > 0 && prevWeek.submissions.length > 0
      ? selectedWeek.avgWpm - prevWeek.avgWpm
      : null;

  const levelCounts = useMemo(() => {
    const counts: Record<StudentLevel, number> = {
      مبتدئة: 0,
      متوسطة: 0,
      متقدمة: 0,
      متميزة: 0,
    };
    for (const s of students) {
      counts[s.level] = (counts[s.level] ?? 0) + 1;
    }
    return counts;
  }, [students]);

  const studentProgressRows = useMemo(() => {
    return students.map((student) => {
      const allSubs = submissions
        .filter((sub) => sub.studentId === student.id)
        .sort((a, b) => new Date(a.submittedAt).getTime() - new Date(b.submittedAt).getTime());

      const weekSubs = selectedWeek
        ? selectedWeek.submissions.filter((sub) => sub.studentId === student.id)
        : [];

      const firstSub = allSubs[0] ?? null;
      const latestSub = allSubs[allSubs.length - 1] ?? null;
      const prevSub = allSubs.length >= 2 ? allSubs[allSubs.length - 2] : null;

      const accuracyChange =
        firstSub && latestSub && allSubs.length >= 2
          ? latestSub.accuracyPercent - firstSub.accuracyPercent
          : null;

      const errorChange =
        firstSub && latestSub && allSubs.length >= 2
          ? firstSub.errorCount - latestSub.errorCount
          : null;

      const weekAvgAccuracy =
        weekSubs.length > 0
          ? Math.round(weekSubs.reduce((sum, s) => sum + s.accuracyPercent, 0) / weekSubs.length)
          : null;

      return {
        student,
        allSubs,
        weekSubs,
        weekAvgAccuracy,
        firstSub,
        prevSub,
        latestSub,
        accuracyChange,
        errorChange,
      };
    });
  }, [students, submissions, selectedWeek]);

  const handleGenerateWeeklySummary = async () => {
    if (!selectedWeek) return;
    setGeneratingSummary(true);
    setSummaryError('');
    try {
      const res = await fetch('/api/teacher/weekly-report/summary', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          weekKey: selectedWeek.weekKey,
          weekLabel: selectedWeek.label,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setSummaryError(data.error || 'تعذر توليد الملخص الأسبوعي.');
        return;
      }
      setAiSummary(data.summary as WeeklyClassSummary);
    } catch {
      setSummaryError('تعذر الاتصال بالخادم لتوليد الملخص الأسبوعي.');
    } finally {
      setGeneratingSummary(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-[#F5F1FA] border border-[#D4C8E8] rounded-2xl p-5 sm:p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-[#4D406B] mb-1">
            <Calendar className="w-3.5 h-3.5 text-[#654597]" />
            <span>متابعة التطور الأسبوعي</span>
          </div>
          <h3 className="font-editorial text-2xl font-bold text-[#261C3D]">
            التقرير الأسبوعي لمستوى الطالبات وتقدمهن
          </h3>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <select
            aria-label="اختيار الأسبوع"
            value={selectedWeek?.weekKey ?? currentWeekKey}
            onChange={(e) => {
              setSelectedWeekKey(e.target.value);
              setAiSummary(null);
            }}
            className="px-3.5 py-2 rounded-xl bg-[#EFEAF7] border border-[#D4C8E8] text-sm text-[#261C3D] focus:outline-none focus:ring-2 focus:ring-[#654597]"
          >
            {weekBuckets
              .slice()
              .reverse()
              .map((b) => (
                <option key={b.weekKey} value={b.weekKey}>
                  {b.label} ({b.submissions.length} قراءة)
                </option>
              ))}
          </select>

          <button
            type="button"
            disabled={generatingSummary || submissions.length === 0}
            onClick={handleGenerateWeeklySummary}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#654597] hover:bg-[#533680] disabled:opacity-55 text-[#F7F4FC] text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>
              {generatingSummary ? 'جاري إعداد الخلاصة...' : 'خلاصة أسبوعية ذكية (Gemini)'}
            </span>
          </button>
        </div>
      </div>

      {summaryError && (
        <div
          role="alert"
          className="flex items-center gap-2.5 p-3.5 rounded-xl bg-[#F1DCE3] border border-[#DFC0CA] text-[#7D2943] text-sm"
        >
          <AlertCircle className="w-5 h-5 shrink-0" />
          <span>{summaryError}</span>
        </div>
      )}

      {aiSummary && (
        <div className="bg-[#E8EFEA] border border-[#C7D8CD] rounded-2xl p-5 sm:p-6 space-y-4 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#C7D8CD]">
            <h4 className="font-semibold text-[#233D33]">
              الخلاصة التربوية الأسبوعية · {aiSummary.weekLabel}
            </h4>
            <span className="text-xs text-[#436B5D]">تقرير أسبوعي مولّد عبر Gemini</span>
          </div>

          <p className="text-[#1F332B] leading-relaxed">{aiSummary.executiveSummary}</p>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {aiSummary.topImprovers.length > 0 && (
              <div>
                <div className="text-xs font-semibold text-[#2E5245] mb-1.5">
                  الطالبات الأكثر تقدماً:
                </div>
                <ul className="list-disc list-inside space-y-1 text-xs text-[#2D4A3F]">
                  {aiSummary.topImprovers.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              </div>
            )}

            {aiSummary.classFocusAreas.length > 0 && (
              <div>
                <div className="text-xs font-semibold text-[#2E5245] mb-1.5">
                  أولويات التركيز للأسبوع القادم:
                </div>
                <ul className="list-disc list-inside space-y-1 text-xs text-[#2D4A3F]">
                  {aiSummary.classFocusAreas.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {aiSummary.nextWeekPlan && (
            <div className="pt-2 border-t border-[#C7D8CD] text-xs text-[#233D33] leading-relaxed">
              <strong>توصية الأسبوع القادم: </strong>
              {aiSummary.nextWeekPlan}
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-[#F5F1FA] border border-[#D4C8E8] rounded-2xl p-5 space-y-1">
          <div className="text-xs text-[#4D406B]">قراءات الأسبوع المختار</div>
          <div className="font-timer text-3xl font-bold text-[#261C3D]">
            {selectedWeek?.submissions.length ?? 0}
          </div>
          <div className="text-xs text-[#6C5E8A]">
            بمشاركة {selectedWeek?.activeStudentsCount ?? 0} من {students.length} طالبة
          </div>
        </div>

        <div className="bg-[#F5F1FA] border border-[#D4C8E8] rounded-2xl p-5 space-y-1">
          <div className="text-xs text-[#4D406B]">متوسط الدقة الأسبوعي</div>
          <div className="font-timer text-3xl font-bold text-[#261C3D]">
            {selectedWeek && selectedWeek.submissions.length > 0
              ? `${selectedWeek.avgAccuracy}%`
              : '—'}
          </div>
          <div className="text-xs text-[#6C5E8A]">
            {accuracyDelta !== null ? (
              accuracyDelta > 0 ? (
                <span className="text-[#436B5D] font-medium">
                  تحسن +{accuracyDelta}% عن الأسبوع السابق
                </span>
              ) : accuracyDelta < 0 ? (
                <span className="text-[#9B3B58] font-medium">
                  تراجع {accuracyDelta}% عن الأسبوع السابق
                </span>
              ) : (
                <span>ثبات في الدقة عن الأسبوع السابق</span>
              )
            ) : (
              <span>متوسط دقة نطق الكلمات</span>
            )}
          </div>
        </div>

        <div className="bg-[#F5F1FA] border border-[#D4C8E8] rounded-2xl p-5 space-y-1">
          <div className="text-xs text-[#4D406B]">متوسط سرعة القراءة</div>
          <div className="font-timer text-3xl font-bold text-[#261C3D]">
            {selectedWeek && selectedWeek.submissions.length > 0
              ? `${selectedWeek.avgWpm}`
              : '—'}
            {selectedWeek && selectedWeek.submissions.length > 0 && (
              <span className="text-sm font-ui font-normal text-[#4D406B] mr-1">كلمة/د</span>
            )}
          </div>
          <div className="text-xs text-[#6C5E8A]">
            {wpmDelta !== null ? (
              wpmDelta >= 0 ? (
                <span className="text-[#436B5D] font-medium">+{wpmDelta} كلمة/د مقارنة بالسابق</span>
              ) : (
                <span>{wpmDelta} كلمة/د مقارنة بالسابق</span>
              )
            ) : (
              <span>معدل الطلاقة الأسبوعي</span>
            )}
          </div>
        </div>

        <div className="bg-[#F5F1FA] border border-[#D4C8E8] rounded-2xl p-5 space-y-2">
          <div className="text-xs text-[#4D406B]">توزيع مستويات الطالبات</div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs pt-1">
            {LEVELS.map((lvl) => (
              <div key={lvl} className="flex items-center justify-between text-[#261C3D]">
                <span className="text-[#4D406B]">{lvl}</span>
                <strong className="font-timer">{levelCounts[lvl]}</strong>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="bg-[#F5F1FA] border border-[#D4C8E8] rounded-2xl p-5 sm:p-6 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-[#654597]" />
            <h4 className="font-semibold text-base text-[#261C3D]">
              منحنى تطور متوسط الدقة عبر الأسابيع
            </h4>
          </div>
          <span className="text-xs text-[#6C5E8A]">أحدث {Math.min(8, weekBuckets.length)} أسابيع</span>
        </div>

        {submissions.length === 0 ? (
          <p className="text-sm text-[#4D406B] py-6 text-center">
            ستظهر أعمدة التطور الأسبوعي تلقائياً فور بدء الطالبات بإرسال قراءاتهن.
          </p>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-3 items-end pt-2">
            {weekBuckets.slice(-8).map((bucket) => {
              const isSelected = bucket.weekKey === selectedWeek?.weekKey;
              const barHeight = bucket.submissions.length > 0 ? Math.max(16, bucket.avgAccuracy) : 8;
              return (
                <button
                  key={bucket.weekKey}
                  type="button"
                  onClick={() => setSelectedWeekKey(bucket.weekKey)}
                  className={`flex flex-col items-center gap-2 p-2.5 rounded-xl border transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-[#E5DDF2] border-[#654597]'
                      : 'bg-[#EFEAF7] border-[#DFD5EE] hover:border-[#C3B2DF]'
                  }`}
                >
                  <span className="font-timer text-xs font-semibold text-[#261C3D]">
                    {bucket.submissions.length > 0 ? `${bucket.avgAccuracy}%` : '—'}
                  </span>
                  <div className="w-full h-24 flex items-end justify-center px-2">
                    <div
                      className={`w-full max-w-[36px] rounded-t-lg transition-all ${
                        bucket.submissions.length > 0 ? 'bg-[#654597]' : 'bg-[#D4C8E8]'
                      }`}
                      style={{ height: `${barHeight}%`, opacity: isSelected ? 1 : 0.7 }}
                    />
                  </div>
                  <div className="text-[11px] text-[#4D406B] text-center leading-tight">
                    {formatShortArabicDate(bucket.weekStart)}
                  </div>
                  <div className="text-[10px] text-[#6C5E8A] font-timer">
                    {bucket.submissions.length} قراءة
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="bg-[#F5F1FA] border border-[#D4C8E8] rounded-2xl overflow-hidden">
        <div className="p-5 sm:p-6 border-b border-[#D4C8E8]">
          <h4 className="font-editorial text-xl font-bold text-[#261C3D]">
            تقدم الطالبات وتطور أدائهن بمرور الوقت
          </h4>
          <p className="text-xs text-[#4D406B] mt-1">
            مقارنة بين أول قراءة مسجلة وأحدث قراءة لكل طالبة بالإضافة إلى نشاطها في الأسبوع المختار
          </p>
        </div>

        {studentProgressRows.length === 0 ? (
          <div className="p-8 text-center text-sm text-[#4D406B]">
            لا توجد طالبات مسجلات لعرض التقرير الأسبوعي.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right text-sm">
              <thead className="bg-[#EFEAF7] text-xs text-[#4D406B] border-b border-[#D4C8E8]">
                <tr>
                  <th className="py-3.5 px-4 font-semibold">الطالبة</th>
                  <th className="py-3.5 px-4 font-semibold">المستوى</th>
                  <th className="py-3.5 px-4 font-semibold">قراءات الأسبوع</th>
                  <th className="py-3.5 px-4 font-semibold">متوسط دقة الأسبوع</th>
                  <th className="py-3.5 px-4 font-semibold">التطور عبر الزمن</th>
                  <th className="py-3.5 px-4 font-semibold">السرعة والأخطاء (الأحدث)</th>
                  <th className="py-3.5 px-4 font-semibold">خط القراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E3DAF0]">
                {studentProgressRows.map((row) => (
                  <tr key={row.student.id} className="hover:bg-[#EFEAF7]/60">
                    <td className="py-3.5 px-4 font-medium text-[#261C3D] whitespace-nowrap">
                      {row.student.name}
                    </td>
                    <td className="py-3.5 px-4 text-[#4D406B] whitespace-nowrap">
                      {row.student.level}
                    </td>
                    <td className="py-3.5 px-4 font-timer text-[#261C3D] whitespace-nowrap">
                      {row.weekSubs.length} / {row.allSubs.length} إجمالي
                    </td>
                    <td className="py-3.5 px-4 font-timer font-semibold text-[#261C3D] whitespace-nowrap">
                      {row.weekAvgAccuracy !== null ? `${row.weekAvgAccuracy}%` : '—'}
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      {row.accuracyChange !== null ? (
                        row.accuracyChange > 0 ? (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-[#436B5D]">
                            <ArrowUpRight className="w-3.5 h-3.5" />
                            <span>تحسن +{row.accuracyChange}%</span>
                          </span>
                        ) : row.accuracyChange < 0 ? (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-[#9B3B58]">
                            <ArrowDownRight className="w-3.5 h-3.5" />
                            <span>يحتاج متابعة ({row.accuracyChange}%)</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-xs text-[#4D406B]">
                            <Minus className="w-3.5 h-3.5" />
                            <span>أداء مستقر</span>
                          </span>
                        )
                      ) : row.latestSub ? (
                        <span className="text-xs text-[#6C5E8A]">قراءة أولى ({row.latestSub.accuracyPercent}%)</span>
                      ) : (
                        <span className="text-xs text-[#6C5E8A]">بانتظار أول قراءة</span>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-xs text-[#4D406B] whitespace-nowrap">
                      {row.latestSub ? (
                        <span className="font-timer">
                          {row.latestSub.wordsPerMinute} كلمة/د · {row.latestSub.errorCount} أخطاء
                          {row.errorChange !== null && row.errorChange > 0
                            ? ` (انخفضت ${row.errorChange})`
                            : ''}
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="py-3.5 px-4">
                      {row.allSubs.length === 0 ? (
                        <span className="text-xs text-[#6C5E8A]">—</span>
                      ) : (
                        <div className="flex items-center gap-1.5 font-timer text-xs text-[#4D406B]">
                          {row.allSubs.slice(-5).map((sub, i) => (
                            <span
                              key={sub.id}
                              title={`${formatShortArabicDate(new Date(sub.submittedAt))}: ${sub.accuracyPercent}%`}
                              className="inline-flex items-center gap-1"
                            >
                              {i > 0 && <span aria-hidden="true">←</span>}
                              <span className="text-[#261C3D]">{sub.accuracyPercent}%</span>
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
