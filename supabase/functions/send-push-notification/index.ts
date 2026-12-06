import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.117.2';
import webpush from 'npm:web-push@3.6.7';

// A confirmation older than this is not announced again
const RECENT_CONFIRMATION_MS = 10 * 60 * 1000;
const PUSH_TTL_SECONDS = 3600;
const PUSH_TIMEOUT_MS = 5000;

const allowedOrigin = Deno.env.get('ALLOWED_ORIGIN') || '*';

const corsHeaders = {
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const jsonHeaders = {
    ...corsHeaders,
    'Content-Type': 'application/json',
};

// Module-scope initialization: reused across warm Edge Function invocations
const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
const publicVapidKey = Deno.env.get('VAPID_PUBLIC_KEY') || '';
const privateVapidKey = Deno.env.get('VAPID_PRIVATE_KEY') || '';
const vapidSubject = Deno.env.get('VAPID_SUBJECT') || 'mailto:noreply@corkcitypartnership.ie';

const supabase: SupabaseClient | null =
    supabaseUrl && supabaseServiceKey
        ? createClient(supabaseUrl, supabaseServiceKey, {
              auth: { persistSession: false, autoRefreshToken: false },
          })
        : null;

let vapidConfigured = false;
if (publicVapidKey && privateVapidKey) {
    webpush.setVapidDetails(vapidSubject, publicVapidKey, privateVapidKey);
    vapidConfigured = true;
}

interface PushSubscriptionRow {
    id: string;
    user_id: string;
    endpoint: string;
    p256dh: string;
    auth: string;
}

type ClaimOutcome =
    | { outcome: 'not_found' }
    | { outcome: 'not_recent' }
    | { outcome: 'already_sent' }
    | {
          outcome: 'claimed';
          enrollment_id: string;
          student_name: string;
          course_name: string;
          subscriptions: PushSubscriptionRow[];
      };

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: jsonHeaders });
}

function isMissingRpcError(err: { code?: string; message?: string } | null | undefined): boolean {
    return (
        err?.code === 'PGRST202' ||
        err?.code === '42883' ||
        /claim_enrollment_confirmation_push/i.test(err?.message || '')
    );
}

/**
 * Fallback for environments where migration 110 has not yet been applied.
 * Once migration 110 is present, `claim_enrollment_confirmation_push` collapses all
 * of these round-trips into 1 single Postgres RPC call.
 */
async function legacyClaimAndLoad(client: SupabaseClient, enrollmentId: string): Promise<ClaimOutcome> {
    const { data: enrollment, error: enrollmentError } = await client
        .from('enrollments')
        .select(`
            id,
            status,
            confirmed_at,
            students ( first_name, last_name ),
            courses ( name )
        `)
        .eq('id', enrollmentId)
        .single();

    if (enrollmentError || !enrollment) {
        console.warn(`[Edge Function] Enrollment not found (${enrollmentId}):`, enrollmentError?.message || '');
        return { outcome: 'not_found' };
    }

    const confirmedAt = enrollment.confirmed_at ? new Date(enrollment.confirmed_at).getTime() : NaN;
    if (enrollment.status !== 'confirmed' || !(Date.now() - confirmedAt <= RECENT_CONFIRMATION_MS)) {
        return { outcome: 'not_recent' };
    }

    const { data: claimed, error: claimError } = await client
        .from('enrollments')
        .update({ confirmed_push_sent_at: new Date().toISOString() })
        .eq('id', enrollmentId)
        .is('confirmed_push_sent_at', null)
        .select('id');

    if (claimError) {
        const isMissingColumn =
            claimError.code === '42703' ||
            claimError.code === 'PGRST204' ||
            /confirmed_push_sent_at/i.test(claimError.message || '');
        if (!isMissingColumn) {
            throw new Error(`Failed to claim enrollment notification: ${claimError.message}`);
        }
        console.warn('[Edge Function] confirmed_push_sent_at column missing; skipping deduplication.');
    } else if (!claimed || claimed.length === 0) {
        return { outcome: 'already_sent' };
    }

    const { data: allSubscriptions, error: subsError } = await client
        .from('user_push_subscriptions')
        .select('id, user_id, endpoint, p256dh, auth');

    if (subsError) {
        throw new Error(`Failed to fetch subscriptions: ${subsError.message}`);
    }

    const rows = (allSubscriptions || []) as PushSubscriptionRow[];
    const userIds = [...new Set(rows.map((sub) => sub.user_id).filter(Boolean))];
    const adminIds = new Set<string>();
    await Promise.all(
        userIds.map(async (id) => {
            const { data, error } = await client.auth.admin.getUserById(id);
            const role = data?.user?.app_metadata?.role;
            if (!error && data?.user && (!role || role === 'admin')) {
                adminIds.add(id);
            }
        }),
    );

    const student = (enrollment as unknown as { students?: { first_name?: string; last_name?: string } | null }).students;
    const course = (enrollment as unknown as { courses?: { name?: string } | null }).courses;
    const studentName = student ? `${student.first_name || ''} ${student.last_name || ''}`.trim() || 'A student' : 'A student';
    const courseName = course?.name?.trim() || 'a course';

    return {
        outcome: 'claimed',
        enrollment_id: enrollment.id,
        student_name: studentName,
        course_name: courseName,
        subscriptions: rows.filter((sub) => adminIds.has(sub.user_id)),
    };
}

Deno.serve(async (req) => {
    // Handle CORS preflight requests
    if (req.method === 'OPTIONS') {
        return new Response('ok', { headers: corsHeaders });
    }

    try {
        if (!supabase) {
            throw new Error('Missing Supabase environment variables.');
        }

        // 1. Authenticate caller (require valid Supabase anon/service key or valid authenticated session)
        const authHeader = req.headers.get('authorization') || req.headers.get('Authorization');
        const apiKey = req.headers.get('apikey') || req.headers.get('ApiKey');

        const hasValidKey =
            (apiKey && (apiKey === supabaseServiceKey || (supabaseAnonKey && apiKey === supabaseAnonKey))) ||
            (authHeader && (authHeader === `Bearer ${supabaseServiceKey}` || (supabaseAnonKey && authHeader === `Bearer ${supabaseAnonKey}`)));

        if (!hasValidKey) {
            const token = authHeader?.replace(/^Bearer\s+/i, '');
            if (!token) {
                return jsonResponse({ error: 'Unauthorized: missing authorization' }, 401);
            }
            const { data: { user }, error: authErr } = await supabase.auth.getUser(token);
            if (authErr || !user) {
                return jsonResponse({ error: 'Unauthorized: invalid credentials' }, 401);
            }
        }

        // 2. Parse request payload safely (should contain enrollment_id)
        let body: Record<string, unknown>;
        try {
            const parsed = await req.json();
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                return jsonResponse({ error: 'Invalid JSON payload' }, 400);
            }
            body = parsed as Record<string, unknown>;
        } catch {
            return jsonResponse({ error: 'Invalid JSON payload' }, 400);
        }

        const enrollment_id = typeof body.enrollment_id === 'string' ? body.enrollment_id.trim() : '';
        if (!enrollment_id) {
            return jsonResponse({ error: 'Missing enrollment_id' }, 400);
        }

        // 3. Verify VAPID config BEFORE claiming so misconfiguration never suppresses retries
        if (!vapidConfigured) {
            throw new Error('VAPID public or private key is missing in environmental variables.');
        }

        // 4. 1-hop atomic claim + student/course details + admin subscriptions (migration 110)
        let claim: ClaimOutcome;
        const { data: rpcData, error: rpcError } = await supabase.rpc('claim_enrollment_confirmation_push', {
            p_enrollment_id: enrollment_id,
        });

        if (rpcError) {
            if (!isMissingRpcError(rpcError)) {
                throw new Error(`Failed to claim enrollment confirmation push: ${rpcError.message}`);
            }
            console.warn('[Edge Function] claim_enrollment_confirmation_push RPC missing (migration 110 not applied); using legacy fallback.');
            claim = await legacyClaimAndLoad(supabase, enrollment_id);
        } else {
            claim = rpcData as ClaimOutcome;
        }

        if (claim.outcome === 'not_found') {
            return jsonResponse({ error: 'Enrollment not found' }, 404);
        }
        if (claim.outcome === 'not_recent') {
            return jsonResponse({ message: 'Enrollment is not a recent confirmation; nothing to notify.' });
        }
        if (claim.outcome === 'already_sent') {
            return jsonResponse({ message: 'Push notification already sent for this enrollment.' });
        }

        const subscriptions = Array.isArray(claim.subscriptions) ? claim.subscriptions : [];
        if (subscriptions.length === 0) {
            return jsonResponse({ message: 'No admin push subscriptions found to notify.' });
        }

        // 5. Build the push payload JSON
        const payload = JSON.stringify({
            title: '✅ Enrollment Confirmed',
            body: `${claim.student_name} confirmed for ${claim.course_name}`,
            url: '/enrollments',
            tag: `confirm-${claim.enrollment_id}`,
            requireInteraction: true,
        });

        // 6. Deliver notifications concurrently with a 5 s timeout per push endpoint
        const expiredSubIds: string[] = [];
        let deliveredCount = 0;

        await Promise.allSettled(
            subscriptions.map(async (sub) => {
                const pushSubscription = {
                    endpoint: sub.endpoint,
                    keys: {
                        p256dh: sub.p256dh,
                        auth: sub.auth,
                    },
                };

                try {
                    await webpush.sendNotification(pushSubscription, payload, {
                        TTL: PUSH_TTL_SECONDS,
                        timeout: PUSH_TIMEOUT_MS,
                    });
                    deliveredCount++;
                } catch (err: unknown) {
                    const statusCode = (err as { statusCode?: number } | null)?.statusCode;
                    console.error(`[Edge Function] Failed to send push to subscription ${sub.id}:`, err);
                    if (statusCode === 410 || statusCode === 404) {
                        expiredSubIds.push(sub.id);
                    }
                }
            }),
        );

        // 7. Single batch DELETE for all expired (404/410) push subscriptions
        if (expiredSubIds.length > 0) {
            const { error: deleteErr } = await supabase
                .from('user_push_subscriptions')
                .delete()
                .in('id', expiredSubIds);

            if (deleteErr) {
                console.error('[Edge Function] Failed to delete expired subscriptions:', deleteErr.message);
            } else {
                console.log(`[Edge Function] Deleted ${expiredSubIds.length} expired subscription(s).`);
            }
        }

        return jsonResponse({
            success: true,
            notified_count: deliveredCount,
            expired_cleaned: expiredSubIds.length,
        });
    } catch (error: unknown) {
        console.error('[Edge Function Error]:', error);
        return jsonResponse({ error: 'Internal server error' }, 500);
    }
});
