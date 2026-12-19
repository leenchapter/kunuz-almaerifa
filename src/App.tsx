import { useState } from 'react';
import { BotanicalImage, ButterflyAccent, LavenderSprig } from './components/BotanicalDecor.tsx';
import { StudentReadingPortal } from './components/StudentReadingPortal.tsx';
import { TeacherDashboard } from './components/TeacherDashboard.tsx';
import type { TeacherInfo } from './types.ts';

type ActiveSection = 'student' | 'teacher';

export interface TeacherSessionState {
  token: string;
  teacher: TeacherInfo;
  actionPinVerified?: boolean;
}

export default function App() {
  const [activeSection, setActiveSection] = useState<ActiveSection>('student');
  const [teacherSession, setTeacherSession] = useState<TeacherSessionState | null>(null);

  return (
    <div className="min-h-screen flex flex-col bg-[#EFEAF7] text-[#261C3D]">
      <header className="border-b border-[#D4C8E8] bg-[#EAE3F5]/90 backdrop-blur-sm">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => setActiveSection('student')}
            className="font-editorial text-2xl font-bold text-[#261C3D] whitespace-nowrap shrink-0 cursor-pointer"
          >
            كنوز المعرفة
          </button>

          <nav className="flex items-center gap-6 text-sm font-medium text-[#4D406B]">
            <button
              type="button"
              onClick={() => setActiveSection('student')}
              className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeSection === 'student'
                  ? 'text-[#261C3D] border-b-2 border-[#654597]'
                  : 'hover:text-[#261C3D]'
              }`}
            >
              بوابة القراءة
            </button>
            <button
              type="button"
              onClick={() => setActiveSection('teacher')}
              className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeSection === 'teacher'
                  ? 'text-[#261C3D] border-b-2 border-[#654597]'
                  : 'hover:text-[#261C3D]'
              }`}
            >
              لوحة المعلمة
            </button>
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              onClick={() => setActiveSection(activeSection === 'teacher' ? 'student' : 'teacher')}
              className="px-4 py-2 rounded-xl bg-[#654597] hover:bg-[#533680] text-[#F7F4FC] text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {activeSection === 'teacher' ? 'بوابة القراءة' : 'لوحة المعلمة'}
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 relative overflow-x-hidden">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 pt-7 pb-14 space-y-8 relative">
          <LavenderSprig className="hidden xl:block w-16 h-28 absolute -right-12 top-16 opacity-75 pointer-events-none" />
          <LavenderSprig className="hidden xl:block w-16 h-28 absolute -left-12 top-32 opacity-75 pointer-events-none" />

          <section className="relative rounded-2xl overflow-hidden border border-[#D4C8E8] bg-[#E5DDF2]">
            <BotanicalImage
              src="/src/assets/images/lavender_nature_banner_1795576721520.jpg"
              alt="حقول الخزامى الهادئة وأغصان الأشجار والفراشات"
              className="w-full h-48 sm:h-56 object-cover object-center opacity-85"
            />
            <div
              className="absolute inset-0 bg-gradient-to-l from-[#EFEAF7]/95 via-[#EFEAF7]/85 to-[#EFEAF7]/40"
              aria-hidden="true"
            />

            <ButterflyAccent className="w-11 h-11 absolute top-5 left-8 pointer-events-none hidden sm:block" />
            <ButterflyAccent
              delayed
              className="w-8 h-8 absolute bottom-6 left-28 pointer-events-none hidden md:block"
            />

            <div className="absolute inset-0 flex flex-col justify-center px-6 sm:px-10 max-w-2xl">
              <div className="flex items-center gap-2 text-xs sm:text-sm font-medium text-[#4D406B] mb-2">
                <span>منصة تعليمية للمعلمات</span>
                <span aria-hidden="true">·</span>
                <span>تحسين جودة القراءة</span>
              </div>
              <h1
                className="font-editorial text-3xl sm:text-5xl font-bold text-[#261C3D] leading-tight"
                style={{ textWrap: 'balance' }}
              >
                كنوز المعرفة
              </h1>
              <p className="text-sm sm:text-base text-[#4D406B] mt-2 leading-relaxed max-w-lg">
                مساحة هادئة مستوحاة من الطبيعة لتنمية طلاقة القراءة وصحة النطق بالاستماع الذكي والتوجيه التربوي.
              </p>
            </div>
          </section>

          {activeSection === 'student' ? (
            <StudentReadingPortal />
          ) : (
            <TeacherDashboard
              session={teacherSession}
              onAuthenticated={(nextSession) => setTeacherSession(nextSession)}
              onActionPinVerified={() =>
                setTeacherSession((prev) => (prev ? { ...prev, actionPinVerified: true } : prev))
              }
              onLogout={() => setTeacherSession(null)}
            />
          )}
        </div>
      </main>

      <footer className="border-t border-[#D4C8E8] bg-[#EAE3F5]/80 py-5 px-4">
        <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-3 text-xs text-[#4D406B]">
          <span>منصة كنوز المعرفة لتحسين جودة القراءة</span>
          <span>حفظ سحابي دائم ومشترك عبر Supabase</span>
        </div>
      </footer>
    </div>
  );
}
