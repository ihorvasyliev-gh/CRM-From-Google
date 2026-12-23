// First: silences the console in production before any other module runs
import './lib/quietConsole'
import React, { Suspense } from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter, Routes, Route } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ReactQueryDevtools } from '@tanstack/react-query-devtools'
import { AuthProvider } from './contexts/AuthContext'
import { lazyWithRetry } from './lib/lazyWithRetry'
import { configureEnrollmentCache } from './lib/enrollmentCache'
import { configureEmailOptOutCache } from './lib/emailOptOut'
import { shouldRetryQuery } from './lib/queryRetry'
import ErrorBoundary from './components/ErrorBoundary'
import UpdateNotice from './components/UpdateNotice'
import { PublicPageFallback, AppFallback } from './components/ui/PageFallbacks'
// Self-hosted variable font (bundled under /assets, no third-party request or preload)
// JetBrains Mono is loaded inside App.tsx only for signed-in staff shells, keeping public routes lean.
import '@fontsource-variable/inter'
import './index.css'

// Code-split routes so public confirmation pages don't download heavy admin bundles
const loadStaffApp = () => import('./staffApp')
const App = lazyWithRetry(loadStaffApp)
const ConfirmationPage = lazyWithRetry(() => import('./components/ConfirmationPage'))
const StatusUpdatePage = lazyWithRetry(() => import('./components/StatusUpdatePage'))
// Cheque requisitions without signing in: made and downloaded in the browser, nothing kept
const PublicChequeRequisitions = lazyWithRetry(() => import('./components/PublicChequeRequisitions'))
// Certificates from any Word template without signing in: filled in the browser, nothing kept
const PublicCertificates = lazyWithRetry(() => import('./components/PublicCertificates'))
// Upcoming course dates with places, confirmed people and the waiting queue: counts only (migration 117)
const PublicSchedule = lazyWithRetry(() => import('./components/PublicSchedule'))

const queryClient = new QueryClient({
    defaultOptions: {
        queries: {
            staleTime: 1000 * 60 * 5, // 5 minutes fresh cache for instant tab switches
            gcTime: 1000 * 60 * 30, // 30 minutes cache persistence across navigation
            refetchOnWindowFocus: false, // Prevent lag spikes/CPU drain when switching windows
            refetchOnReconnect: false, // useGlobalRealtimeSync coordinates reconnect catch-up
            retry: shouldRetryQuery,
        },
    },
})

configureEnrollmentCache(queryClient)
configureEmailOptOutCache(queryClient)

// Opt-in runtime telemetry (?perf=1 or localStorage.crm_perf === '1'): zero cost in normal sessions
try {
    const perfParam = new URLSearchParams(window.location.search).get('perf')
    const perfEnabled = perfParam === '1' || (perfParam !== '0' && window.localStorage.getItem('crm_perf') === '1')
    if (perfEnabled) {
        void import('./lib/perfTelemetry').then(m => m.installPerfTelemetry(queryClient))
    }
} catch {
    // Ignore storage/URL errors in restricted contexts
}

const draw = () => ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
        <ErrorBoundary>
            <QueryClientProvider client={queryClient}>
                <BrowserRouter>
                    <Routes>
                        <Route path="/confirm" element={<Suspense fallback={<PublicPageFallback />}><ConfirmationPage /></Suspense>} />
                        <Route path="/c/:token" element={<Suspense fallback={<PublicPageFallback />}><ConfirmationPage /></Suspense>} />
                        <Route path="/status" element={<Suspense fallback={<PublicPageFallback />}><StatusUpdatePage /></Suspense>} />
                        <Route path="/cheque" element={<Suspense fallback={<PublicPageFallback />}><PublicChequeRequisitions /></Suspense>} />
                        <Route path="/certificates" element={<Suspense fallback={<PublicPageFallback />}><PublicCertificates /></Suspense>} />
                        <Route path="/schedule" element={<Suspense fallback={<PublicPageFallback />}><PublicSchedule /></Suspense>} />
                        <Route path="/*" element={
                            <Suspense fallback={<AppFallback />}>
                                <AuthProvider>
                                    <App />
                                </AuthProvider>
                            </Suspense>
                        } />
                    </Routes>
                </BrowserRouter>
                {import.meta.env.DEV && <ReactQueryDevtools initialIsOpen={false} />}
            </QueryClientProvider>
        </ErrorBoundary>
        <UpdateNotice />
    </React.StrictMode>,
)

// Public pages are drawn at once. The staff app waits under the boot splash (index.html) until its code
// and the page it opens on are here: React keeps a loading fallback up for at least 300 ms, so drawing
// earlier only adds spinners. If something can't be loaded, drawing it tries again, with recovery.
const { pathname } = window.location
if (/^\/(confirm|c|status|cheque|certificates|schedule)(\/|$)/.test(pathname)) {
    draw()
} else {
    void App.preload()
        .then(loadStaffApp)
        .then(staff => staff.preloadStartPage(pathname))
        .catch(() => { /* see above */ })
        .then(draw)
}
