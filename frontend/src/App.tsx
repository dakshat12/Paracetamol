import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppSettingsProvider } from './context/AppSettingsContext';
import { AuthProvider } from './context/AuthContext';
import { DemoFamilyProvider } from './context/DemoFamilyContext';
import { SafetyCheckProvider } from './context/SafetyCheckContext';
import { DoseLogProvider } from './context/DoseLogContext';
import { PageSpeechProvider } from './context/PageSpeechContext';
import { AppShell } from './components/layout/AppShell';
import { AppErrorBoundary } from './components/layout/AppErrorBoundary';
import { GlobalChatbotWidget } from './components/chat/GlobalChatbotWidget';
import { UiLanguageBridge } from './components/layout/UiLanguageBridge';
import { RouteScrollManager } from './components/layout/RouteScrollManager';
import {
  AdminGuard,
  DoctorGuard,
  PatientOrCaregiverGuard,
} from './components/auth/RouteGuards';
import { LandingPage } from './pages/LandingPage';
import { AuthPage } from './pages/AuthPage';
import { ResetPasswordPage } from './pages/ResetPasswordPage';
import { DoctorChatPage, DoctorDashboardPage } from './pages/DoctorDashboardPage';
import { AdminPage } from './pages/AdminPage';
import { TodayPage } from './pages/TodayPage';
import { HealthProfilePage } from './pages/HealthProfilePage';
import { EmergencyCardPage } from './pages/EmergencyCardPage';
import { HomePage } from './pages/HomePage';
import { AllPage } from './pages/AllPage';
import { MedicinesPage } from './pages/MedicinesPage';
import { SafetyPage } from './pages/SafetyPage';
import { FamilyPage } from './pages/FamilyPage';
import { DoctorsPage } from './pages/DoctorsPage';
import { AppointmentsPage } from './pages/AppointmentsPage';
import { PrescriptionScanPage } from './pages/PrescriptionScanPage';
import { PrivacyPage } from './pages/PrivacyPage';
import { ReportsPage } from './pages/ReportsPage';
import { MedicalReportsPage } from './pages/MedicalReportsPage';
import { OfflineAndRemindersPage } from './pages/OfflineAndRemindersPage';
import { TestingPage } from './pages/TestingPage';
import { VitalsPage } from './pages/VitalsPage';
import { InventoryPage } from './pages/InventoryPage';
import { InsurancePage } from './pages/InsurancePage';
import { EducationHubPage } from './pages/EducationHubPage';
import { HistoryPage } from './pages/HistoryPage';

export function App() {
  return (
    <AppErrorBoundary>
      <AppSettingsProvider>
        <AuthProvider>
          <DemoFamilyProvider>
            <SafetyCheckProvider>
              <DoseLogProvider>
                <PageSpeechProvider>
                <BrowserRouter>
                <RouteScrollManager />
                <UiLanguageBridge />
                <Routes>
                  <Route path="/" element={<LandingPage />} />
                  <Route path="/auth" element={<AuthPage />} />
                  <Route path="/auth/reset" element={<ResetPasswordPage />} />

                  {/* Patient & caregiver routes (also open to Guest Demo; doctors redirect to /doctor) */}
                  <Route element={<PatientOrCaregiverGuard />}>
                    <Route
                      path="/app/complete-profile"
                      element={<HealthProfilePage onboardingMode />}
                    />
                    <Route path="/app" element={<AppShell />}>
                      <Route index element={<HomePage />} />
                      <Route path="today" element={<TodayPage />} />
                      <Route path="history" element={<HistoryPage />} />
                      <Route path="profile" element={<HealthProfilePage />} />
                      <Route path="card" element={<EmergencyCardPage />} />
                      <Route path="medicines" element={<MedicinesPage />} />
                      <Route path="scan" element={<PrescriptionScanPage />} />
                      <Route path="safety" element={<SafetyPage />} />
                      <Route path="family" element={<FamilyPage />} />
                      <Route path="doctors" element={<DoctorsPage />} />
                      <Route path="appointments" element={<AppointmentsPage />} />
                      <Route path="privacy" element={<PrivacyPage />} />
                      <Route path="reports" element={<ReportsPage />} />
                      <Route path="medical-reports" element={<MedicalReportsPage />} />
                      <Route path="offline" element={<OfflineAndRemindersPage />} />
                      <Route path="vitals" element={<VitalsPage />} />
                      <Route path="inventory" element={<InventoryPage />} />
                      <Route path="insurance" element={<InsurancePage />} />
                      <Route path="child-routine" element={<Navigate to="/app/today" replace />} />
                      <Route path="learn" element={<EducationHubPage />} />
                      <Route path="learn/:slug" element={<EducationHubPage />} />
                      {import.meta.env.DEV && <Route path="testing" element={<TestingPage />} />}
                      <Route path="all" element={<AllPage />} />
                    </Route>
                  </Route>

                  {/* Doctor-only workspace (uses the same AppShell and shared pages as patients) */}
                  <Route element={<DoctorGuard />}>
                    <Route path="/doctor" element={<AppShell />}>
                      <Route index element={<DoctorDashboardPage section="home" />} />
                      <Route path="requests" element={<DoctorDashboardPage section="requests" />} />
                      <Route
                        path="availability"
                        element={<DoctorDashboardPage section="availability" />}
                      />
                      <Route path="profile" element={<DoctorDashboardPage section="profile" />} />
                      <Route path="chat" element={<DoctorChatPage />} />
                      <Route path="safety" element={<SafetyPage />} />
                      <Route path="medicines" element={<MedicinesPage />} />
                      <Route path="reports" element={<ReportsPage />} />
                      <Route path="card" element={<EmergencyCardPage />} />
                      <Route path="all" element={<AllPage />} />
                      <Route path="*" element={<Navigate to="/doctor" replace />} />
                    </Route>
                  </Route>

                  {/* Admin-only workspace (set manually in Supabase; never via public sign-up) */}
                  <Route element={<AdminGuard />}>
                    <Route path="/admin" element={<AdminPage />} />
                    <Route path="/admin/*" element={<AdminPage />} />
                  </Route>

                  {/* Convenience redirects */}
                  <Route path="/today" element={<Navigate to="/app/today" replace />} />
                  <Route path="/profile" element={<Navigate to="/app/profile" replace />} />
                  <Route path="/card" element={<Navigate to="/app/card" replace />} />
                  <Route path="/all" element={<Navigate to="/app/all" replace />} />
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
                <GlobalChatbotWidget />
                </BrowserRouter>
                </PageSpeechProvider>
              </DoseLogProvider>
            </SafetyCheckProvider>
          </DemoFamilyProvider>
        </AuthProvider>
      </AppSettingsProvider>
    </AppErrorBoundary>
  );
}
