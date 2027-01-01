import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Copy, Check, Plus, RefreshCw, Users } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import {
  isSessionExpiredError,
  toPlainServiceError,
  withTimeout,
} from '../../lib/plainErrors';
import { formatMedicineLineText } from '../../lib/formatMedicineText';

interface FamilyRow {
  id: string;
  name: string;
  created_by: string;
}

interface InviteRow {
  id: string;
  family_id: string;
  code: string;
  expires_at: string;
  revoked: boolean;
}

interface MemberLinkRow {
  id: string;
  family_id: string;
  patient_user_id: string;
  caregiver_user_id: string;
  share_profile: boolean;
  share_medicines: boolean;
  share_dose_logs: boolean;
  share_records: boolean;
  share_vitals: boolean;
  share_alerts: boolean;
}

interface SharedVitalRow {
  id: string;
  recorded_at: string;
  bp_systolic: number | null;
  bp_diastolic: number | null;
  blood_sugar_mg_dl: number | null;
  weight_kg: number | null;
  temperature_c: number | null;
}

interface SharedAlertItem {
  id: string;
  title: string;
  detail: string;
}

interface SharedPersonSummary {
  link: MemberLinkRow;
  personName: string;
  medicines: { id: string; name: string; schedule_note: string }[];
  todayLogs: { id: string; medicine_name: string; status: string; display_time: string }[];
  allergies: string[] | null;
  recentVitals: SharedVitalRow[];
  sharedAlerts: SharedAlertItem[];
}

export function SignedInFamilySection() {
  const { user, handleSessionExpired } = useAuth();
  const [loading, setLoading] = useState(true);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [families, setFamilies] = useState<FamilyRow[]>([]);
  const [invites, setInvites] = useState<InviteRow[]>([]);
  const [mySharingLinks, setMySharingLinks] = useState<(MemberLinkRow & { otherName: string })[]>([]);
  const [sharedWithMe, setSharedWithMe] = useState<SharedPersonSummary[]>([]);

  // Forms
  const [familyName, setFamilyName] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [joinShareMeds, setJoinShareMeds] = useState(true);
  const [joinShareDoses, setJoinShareDoses] = useState(true);
  const [joinShareProfile, setJoinShareProfile] = useState(false);
  const [joinShareRecords, setJoinShareRecords] = useState(false);
  const [joinShareVitals, setJoinShareVitals] = useState(false);
  const [joinShareAlerts, setJoinShareAlerts] = useState(false);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  const loadFamilyData = useCallback(async () => {
    if (!supabase || !user) return;
    setLoading(true);
    setErrorMsg(null);

    try {
      const [
        { data: famRows, error: famErr },
        { data: invRows, error: invErr },
        { data: memberRows, error: memErr },
      ] = await withTimeout(
        Promise.all([
          supabase.from('families').select('id, name, created_by').order('created_at', { ascending: true }),
          supabase
            .from('family_invites')
            .select('id, family_id, code, expires_at, revoked')
            .eq('created_by', user.id)
            .eq('revoked', false)
            .order('created_at', { ascending: false }),
          supabase
            .from('family_members')
            .select(
              'id, family_id, patient_user_id, caregiver_user_id, share_profile, share_medicines, share_dose_logs, share_records, share_vitals, share_alerts',
            ),
        ]),
        12000,
      );

      const firstErr = famErr || invErr || memErr;
      if (firstErr) {
        if (isSessionExpiredError(firstErr)) {
          void handleSessionExpired();
          setErrorMsg(toPlainServiceError(firstErr, 'database'));
          return;
        }
        setErrorMsg(toPlainServiceError(firstErr, 'database'));
      }

      const allLinks = (memberRows ?? []) as MemberLinkRow[];
      const relatedIds = Array.from(
        new Set(
          allLinks
            .flatMap((m) => [m.patient_user_id, m.caregiver_user_id])
            .filter((id) => id !== user.id),
        ),
      );

      const nameMap = new Map<string, string>();
      if (relatedIds.length > 0) {
        const { data: profs } = await withTimeout(
          supabase.from('profiles').select('id, full_name').in('id', relatedIds),
          10000,
        );
        for (const p of profs ?? []) {
          nameMap.set(String(p.id), String(p.full_name || 'Family member'));
        }
      }

      const mine = allLinks
        .filter((m) => m.patient_user_id === user.id)
        .map((m) => ({
          ...m,
          otherName: nameMap.get(m.caregiver_user_id) || 'Family member',
        }));

      const incoming = allLinks.filter((m) => m.caregiver_user_id === user.id);
      const todayKey = new Date().toISOString().slice(0, 10);
      const client = supabase;

      const summaries: SharedPersonSummary[] = await withTimeout(
        Promise.all(
          incoming.map(async (link) => {
            const pid = link.patient_user_id;
            const [medsRes, logsRes, profRes, vitalsRes, alertsRes, lowStockRes] = await Promise.all([
              link.share_medicines
                ? client
                    .from('medicines')
                    .select('id, name, schedule_note')
                    .eq('patient_user_id', pid)
                : Promise.resolve({ data: [] }),
              link.share_dose_logs
                ? client
                    .from('dose_logs')
                    .select('id, medicine_name, status, display_time')
                    .eq('patient_user_id', pid)
                    .eq('date_key', todayKey)
                : Promise.resolve({ data: [] }),
              link.share_profile
                ? client
                    .from('patient_profiles')
                    .select('allergies')
                    .eq('user_id', pid)
                    .maybeSingle()
                : Promise.resolve({ data: null }),
              link.share_vitals
                ? client
                    .from('vitals_logs')
                    .select(
                      'id, recorded_at, bp_systolic, bp_diastolic, blood_sugar_mg_dl, weight_kg, temperature_c',
                    )
                    .eq('patient_user_id', pid)
                    .eq('member_type', 'self')
                    .order('recorded_at', { ascending: false })
                    .limit(3)
                : Promise.resolve({ data: [] }),
              link.share_alerts
                ? client
                    .from('family_alerts')
                    .select('id, title, detail')
                    .eq('patient_user_id', pid)
                    .eq('is_resolved', false)
                    .order('triggered_at', { ascending: false })
                    .limit(5)
                : Promise.resolve({ data: [] }),
              link.share_alerts
                ? client
                    .from('medicine_inventory')
                    .select('id, medicine_name, quantity_on_hand, unit_label, refill_threshold')
                    .eq('patient_user_id', pid)
                    .limit(10)
                : Promise.resolve({ data: [] }),
            ]);

            const alertItems: SharedAlertItem[] = [
              ...((alertsRes.data ?? []) as { id: string; title: string; detail: string }[]).map(
                (a) => ({
                  id: String(a.id),
                  title: String(a.title),
                  detail: String(a.detail || ''),
                }),
              ),
              ...(
                (lowStockRes.data ?? []) as {
                  id: string;
                  medicine_name: string;
                  quantity_on_hand: number;
                  unit_label: string;
                  refill_threshold: number;
                }[]
              )
                .filter((row) => Number(row.quantity_on_hand) <= Number(row.refill_threshold))
                .map((row) => ({
                  id: `inv-${row.id}`,
                  title: `Refill needed: ${row.medicine_name}`,
                  detail: `${row.quantity_on_hand} ${row.unit_label} left (threshold ${row.refill_threshold})`,
                })),
            ];

            return {
              link,
              personName: nameMap.get(pid) || 'Family member',
              medicines: (medsRes.data ?? []) as {
                id: string;
                name: string;
                schedule_note: string;
              }[],
              todayLogs: (logsRes.data ?? []) as {
                id: string;
                medicine_name: string;
                status: string;
                display_time: string;
              }[],
              allergies: Array.isArray(profRes.data?.allergies)
                ? (profRes.data.allergies as string[])
                : null,
              recentVitals: (vitalsRes.data ?? []) as SharedVitalRow[],
              sharedAlerts: alertItems,
            };
          }),
        ),
        12000,
      );

      setFamilies((famRows ?? []) as FamilyRow[]);
      setInvites((invRows ?? []) as InviteRow[]);
      setMySharingLinks(mine);
      setSharedWithMe(summaries);
    } catch (err) {
      setErrorMsg(toPlainServiceError(err, 'database'));
    } finally {
      setLoading(false);
    }
  }, [user, handleSessionExpired]);

  useEffect(() => {
    void loadFamilyData();
  }, [loadFamilyData]);

  const handleCreateFamily = async (event: FormEvent) => {
    event.preventDefault();
    if (!supabase || !user || !familyName.trim()) return;
    setErrorMsg(null);
    setStatusMsg(null);

    try {
      const { error } = await withTimeout(
        supabase.from('families').insert({
          name: familyName.trim(),
          created_by: user.id,
        }),
        12000,
      );

      if (error) {
        if (isSessionExpiredError(error)) void handleSessionExpired();
        setErrorMsg(toPlainServiceError(error, 'database'));
        return;
      }

      setFamilyName('');
      setStatusMsg('Family group created.');
      await loadFamilyData();
    } catch (err) {
      setErrorMsg(toPlainServiceError(err, 'database'));
    }
  };

  const handleCreateInvite = async (familyId: string) => {
    if (!supabase || !user) return;
    setErrorMsg(null);
    setStatusMsg(null);

    try {
      const expiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();

      const { data, error } = await withTimeout(
        supabase
          .from('family_invites')
          .insert({
            family_id: familyId,
            created_by: user.id,
            expires_at: expiresAt,
          })
          .select('code')
          .single(),
        12000,
      );

      if (error) {
        if (isSessionExpiredError(error)) void handleSessionExpired();
        setErrorMsg(toPlainServiceError(error, 'database'));
        return;
      }

      const generatedCode = data?.code ? String(data.code) : '';
      setStatusMsg(
        generatedCode
          ? `Invite code ${generatedCode} created (expires in 48 hours).`
          : 'Invite code created (expires in 48 hours).',
      );
      await loadFamilyData();
    } catch (err) {
      setErrorMsg(toPlainServiceError(err, 'database'));
    }
  };

  const handleAcceptInvite = async (event: FormEvent) => {
    event.preventDefault();
    if (!supabase || !joinCode.trim()) return;
    setErrorMsg(null);
    setStatusMsg(null);

    try {
      const { data, error } = await withTimeout(
        supabase.rpc('accept_family_invite', {
          p_invite_code: joinCode.trim(),
          p_share_medicines: joinShareMeds,
          p_share_doses: joinShareDoses,
          p_share_profile: joinShareProfile,
          p_share_records: joinShareRecords,
          p_share_vitals: joinShareVitals,
          p_share_alerts: joinShareAlerts,
        }),
        12000,
      );

      if (error) {
        if (isSessionExpiredError(error)) void handleSessionExpired();
        setErrorMsg(toPlainServiceError(error, 'database'));
        return;
      }

      const joinedName = (data as { family_name?: string } | null)?.family_name || 'the family';
      setJoinCode('');
      setStatusMsg(`Joined ${joinedName} with your chosen sharing preferences.`);
      await loadFamilyData();
    } catch (err) {
      setErrorMsg(toPlainServiceError(err, 'database'));
    }
  };

  const handleToggleShare = async (
    linkId: string,
    field:
      | 'share_medicines'
      | 'share_dose_logs'
      | 'share_profile'
      | 'share_records'
      | 'share_vitals'
      | 'share_alerts',
    nextVal: boolean,
  ) => {
    if (!supabase) return;
    try {
      const { error } = await withTimeout(
        supabase.from('family_members').update({ [field]: nextVal }).eq('id', linkId),
        12000,
      );
      if (error) {
        if (isSessionExpiredError(error)) void handleSessionExpired();
        setErrorMsg(toPlainServiceError(error, 'database'));
        return;
      }
      setStatusMsg('Sharing settings updated.');
      await loadFamilyData();
    } catch (err) {
      setErrorMsg(toPlainServiceError(err, 'database'));
    }
  };

  const handleWithdrawAll = async (linkId: string) => {
    if (!supabase) return;
    try {
      const { error } = await withTimeout(
        supabase
          .from('family_members')
          .update({
            share_profile: false,
            share_medicines: false,
            share_dose_logs: false,
            share_records: false,
            share_vitals: false,
            share_alerts: false,
          })
          .eq('id', linkId),
        12000,
      );
      if (error) {
        if (isSessionExpiredError(error)) void handleSessionExpired();
        setErrorMsg(toPlainServiceError(error, 'database'));
        return;
      }
      setStatusMsg('Withdrew all sharing for this member.');
      await loadFamilyData();
    } catch (err) {
      setErrorMsg(toPlainServiceError(err, 'database'));
    }
  };

  const handleLeaveLink = async (linkId: string) => {
    if (!supabase) return;
    try {
      const { error } = await withTimeout(
        supabase.from('family_members').delete().eq('id', linkId),
        12000,
      );
      if (error) {
        if (isSessionExpiredError(error)) void handleSessionExpired();
        setErrorMsg(toPlainServiceError(error, 'database'));
        return;
      }
      setStatusMsg('Left family link.');
      await loadFamilyData();
    } catch (err) {
      setErrorMsg(toPlainServiceError(err, 'database'));
    }
  };

  const copyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(code);
      window.setTimeout(() => setCopiedCode(null), 2000);
    } catch {
      // Clipboard may be restricted
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="type-display text-ink">Family and sharing</h1>
          <p className="mt-2 max-w-[60ch] type-body text-muted">
            Create a family, invite family members with a 48-hour code, and choose what to share.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void loadFamilyData()}
            disabled={loading}
            className="inline-flex min-h-[48px] items-center gap-2 rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink hover:bg-subtle"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Refresh</span>
          </button>
          <Link
            to="/app/doctors"
            className="inline-flex min-h-[48px] items-center justify-center rounded-full bg-primary px-5 type-caption font-bold text-on-primary no-underline hover:bg-primary-hover"
          >
            Find a doctor
          </Link>
        </div>
      </div>

      {errorMsg && (
        <div role="alert" className="rounded-[20px] border border-danger-fg/30 bg-danger-bg p-4 type-caption font-bold text-danger-fg">
          {errorMsg}
        </div>
      )}

      {statusMsg && (
        <div role="status" className="rounded-[20px] border border-safe-fg/30 bg-safe-bg p-4 type-caption font-bold text-safe-fg">
          {statusMsg}
        </div>
      )}

      {/* Create family + Invite code */}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-[28px] border border-border-subtle bg-card p-6 space-y-4">
          <h2 className="type-heading text-ink">Your families</h2>

          {families.length > 0 && (
            <ul className="space-y-3">
              {families.map((fam) => {
                const famInvites = invites.filter(
                  (i) => i.family_id === fam.id && new Date(i.expires_at).getTime() > Date.now(),
                );
                return (
                  <li key={fam.id} className="rounded-[20px] border border-border-subtle bg-canvas p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex items-center gap-2 type-body font-bold text-ink">
                        <Users className="h-4 w-4 text-primary" aria-hidden="true" />
                        <span>{fam.name}</span>
                      </span>
                      {fam.created_by === user?.id && (
                        <button
                          type="button"
                          onClick={() => void handleCreateInvite(fam.id)}
                          className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full bg-primary px-4 type-caption font-bold text-on-primary hover:bg-primary-hover"
                        >
                          <Plus className="h-4 w-4" aria-hidden="true" />
                          <span>Create 48-hour code</span>
                        </button>
                      )}
                    </div>

                    {famInvites.length > 0 && (
                      <div className="space-y-2 border-t border-border-subtle pt-3">
                        <p className="type-caption font-bold text-muted">Active invite codes</p>
                        {famInvites.map((inv) => (
                          <div
                            key={inv.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] bg-card px-3.5 py-2 border border-border-subtle"
                          >
                            <div>
                              <code className="type-body font-bold tracking-wider text-primary">
                                {inv.code}
                              </code>
                              <p className="text-[12px] text-muted">
                                Expires {new Date(inv.expires_at).toLocaleString()}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => void copyCode(inv.code)}
                              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-border-subtle bg-canvas px-3.5 type-caption font-bold text-ink hover:bg-subtle"
                            >
                              {copiedCode === inv.code ? (
                                <>
                                  <Check className="h-4 w-4 text-safe-fg" aria-hidden="true" />
                                  <span>Copied</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="h-4 w-4" aria-hidden="true" />
                                  <span>Copy code</span>
                                </>
                              )}
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          <form onSubmit={handleCreateFamily} className="space-y-3 border-t border-border-subtle pt-4">
            <label htmlFor="new-family-name" className="block type-caption font-bold text-ink">
              Create a new family group
            </label>
            <div className="flex flex-wrap gap-2">
              <input
                id="new-family-name"
                type="text"
                required
                value={familyName}
                onChange={(e) => setFamilyName(e.target.value)}
                placeholder="Deshmukh Family"
                className="min-h-[48px] flex-1 rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
              />
              <button
                type="submit"
                className="inline-flex min-h-[48px] items-center justify-center rounded-full bg-primary px-5 type-caption font-bold text-on-primary hover:bg-primary-hover"
              >
                Create family
              </button>
            </div>
          </form>
        </section>

        {/* Join via 48-hour invite code */}
        <section className="rounded-[28px] border border-border-subtle bg-card p-6 space-y-4">
          <h2 className="type-heading text-ink">Join with an invite code</h2>
          <p className="type-caption text-muted">
            Enter a family invite code and choose what you want to share. You can change or
            withdraw sharing at any time.
          </p>

          <form onSubmit={handleAcceptInvite} className="space-y-4">
            <div>
              <label htmlFor="invite-code-input" className="block type-caption font-bold text-ink">
                Invite code
              </label>
              <input
                id="invite-code-input"
                type="text"
                required
                value={joinCode}
                onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                placeholder="A1B2C3D4E5F6"
                className="mt-1.5 min-h-[48px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body font-bold tracking-wider text-ink"
              />
            </div>

            <fieldset className="space-y-2">
              <legend className="type-caption font-bold text-ink">What will you share?</legend>
              <label className="flex min-h-[44px] items-center gap-2.5 type-caption text-ink">
                <input
                  type="checkbox"
                  checked={joinShareMeds}
                  onChange={(e) => setJoinShareMeds(e.target.checked)}
                  className="h-4 w-4 accent-[#A84B2B]"
                />
                <span>Medicines list</span>
              </label>
              <label className="flex min-h-[44px] items-center gap-2.5 type-caption text-ink">
                <input
                  type="checkbox"
                  checked={joinShareDoses}
                  onChange={(e) => setJoinShareDoses(e.target.checked)}
                  className="h-4 w-4 accent-[#A84B2B]"
                />
                <span>Daily dose logs</span>
              </label>
              <label className="flex min-h-[44px] items-center gap-2.5 type-caption text-ink">
                <input
                  type="checkbox"
                  checked={joinShareProfile}
                  onChange={(e) => setJoinShareProfile(e.target.checked)}
                  className="h-4 w-4 accent-[#A84B2B]"
                />
                <span>Share health profile (allergies, conditions, blood group)</span>
              </label>
              <label className="flex min-h-[44px] items-center gap-2.5 type-caption text-ink">
                <input
                  type="checkbox"
                  checked={joinShareRecords}
                  onChange={(e) => setJoinShareRecords(e.target.checked)}
                  className="h-4 w-4 accent-[#A84B2B]"
                />
                <span>Share records</span>
              </label>
              <label className="flex min-h-[44px] items-center gap-2.5 type-caption text-ink">
                <input
                  type="checkbox"
                  checked={joinShareVitals}
                  onChange={(e) => setJoinShareVitals(e.target.checked)}
                  className="h-4 w-4 accent-[#A84B2B]"
                />
                <span>Share vitals (BP, sugar, weight, temperature)</span>
              </label>
              <label className="flex min-h-[44px] items-center gap-2.5 type-caption text-ink">
                <input
                  type="checkbox"
                  checked={joinShareAlerts}
                  onChange={(e) => setJoinShareAlerts(e.target.checked)}
                  className="h-4 w-4 accent-[#A84B2B]"
                />
                <span>Share alerts (missed doses and low-stock refills)</span>
              </label>
            </fieldset>

            <button
              type="submit"
              className="inline-flex min-h-[52px] w-full items-center justify-center rounded-full bg-primary px-6 type-body font-bold text-on-primary hover:bg-primary-hover"
            >
              Accept invite and join
            </button>
          </form>
        </section>
      </div>

      {/* What I share with family */}
      <section className="rounded-[28px] border border-border-subtle bg-card p-6 space-y-4">
        <h2 className="type-heading text-ink">What you share with family</h2>
        {mySharingLinks.length === 0 ? (
          <p className="type-body text-muted">
            No family members are linked to your profile yet.
          </p>
        ) : (
          <ul className="space-y-3">
            {mySharingLinks.map((link) => (
              <li
                key={link.id}
                className="rounded-[20px] border border-border-subtle bg-canvas p-4 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="type-body font-bold text-ink">Sharing with {link.otherName}</p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void handleWithdrawAll(link.id)}
                      className="inline-flex min-h-[44px] items-center rounded-full border border-danger-fg/30 bg-danger-bg px-4 type-caption font-bold text-danger-fg hover:opacity-90"
                    >
                      Withdraw all sharing
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleLeaveLink(link.id)}
                      className="inline-flex min-h-[44px] items-center rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-muted hover:text-ink"
                    >
                      Leave family
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap gap-4">
                  <label className="flex min-h-[44px] items-center gap-2 type-caption font-bold text-ink">
                    <input
                      type="checkbox"
                      checked={link.share_medicines}
                      onChange={(e) =>
                        void handleToggleShare(link.id, 'share_medicines', e.target.checked)
                      }
                      className="h-4 w-4 accent-[#A84B2B]"
                    />
                    <span>Medicines</span>
                  </label>
                  <label className="flex min-h-[44px] items-center gap-2 type-caption font-bold text-ink">
                    <input
                      type="checkbox"
                      checked={link.share_dose_logs}
                      onChange={(e) =>
                        void handleToggleShare(link.id, 'share_dose_logs', e.target.checked)
                      }
                      className="h-4 w-4 accent-[#A84B2B]"
                    />
                    <span>Dose logs</span>
                  </label>
                  <label className="flex min-h-[44px] items-center gap-2 type-caption font-bold text-ink">
                    <input
                      type="checkbox"
                      checked={link.share_profile}
                      onChange={(e) =>
                        void handleToggleShare(link.id, 'share_profile', e.target.checked)
                      }
                      className="h-4 w-4 accent-[#A84B2B]"
                    />
                    <span>Health profile</span>
                  </label>
                  <label className="flex min-h-[44px] items-center gap-2 type-caption font-bold text-ink">
                    <input
                      type="checkbox"
                      checked={link.share_records}
                      onChange={(e) =>
                        void handleToggleShare(link.id, 'share_records', e.target.checked)
                      }
                      className="h-4 w-4 accent-[#A84B2B]"
                    />
                    <span>Records</span>
                  </label>
                  <label className="flex min-h-[44px] items-center gap-2 type-caption font-bold text-ink">
                    <input
                      type="checkbox"
                      checked={Boolean(link.share_vitals)}
                      onChange={(e) =>
                        void handleToggleShare(link.id, 'share_vitals', e.target.checked)
                      }
                      className="h-4 w-4 accent-[#A84B2B]"
                    />
                    <span>Vitals</span>
                  </label>
                  <label className="flex min-h-[44px] items-center gap-2 type-caption font-bold text-ink">
                    <input
                      type="checkbox"
                      checked={Boolean(link.share_alerts)}
                      onChange={(e) =>
                        void handleToggleShare(link.id, 'share_alerts', e.target.checked)
                      }
                      className="h-4 w-4 accent-[#A84B2B]"
                    />
                    <span>Alerts</span>
                  </label>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* What family members have shared with me */}
      <section className="rounded-[28px] border border-border-subtle bg-card p-6 space-y-4">
        <h2 className="type-heading text-ink">Shared with you by family</h2>
        {sharedWithMe.length === 0 ? (
          <p className="type-body text-muted">
            No family members have shared their data with you yet.
          </p>
        ) : (
          <div className="space-y-4">
            {sharedWithMe.map((person) => {
              const nothingShared =
                !person.link.share_medicines &&
                !person.link.share_dose_logs &&
                !person.link.share_records &&
                !person.link.share_profile &&
                !person.link.share_vitals &&
                !person.link.share_alerts;

              return (
                <article
                  key={person.link.id}
                  className="rounded-[20px] border border-border-subtle bg-canvas p-5 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="type-heading text-ink">{person.personName}</h3>
                    <button
                      type="button"
                      onClick={() => void handleLeaveLink(person.link.id)}
                      className="inline-flex min-h-[44px] items-center rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-muted hover:text-ink"
                    >
                      Leave
                    </button>
                  </div>

                  {nothingShared ? (
                    <p className="rounded-[14px] bg-unknown-bg px-4 py-3 type-caption font-bold text-unknown-fg">
                      {person.personName} has not shared medicines, doses, records, vitals, or
                      alerts with you.
                    </p>
                  ) : (
                    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                      <div className="rounded-[16px] border border-border-subtle bg-card p-4">
                        <p className="type-caption font-bold text-muted">Medicines</p>
                        {!person.link.share_medicines ? (
                          <p className="mt-1 type-caption text-muted">Not shared</p>
                        ) : person.medicines.length === 0 ? (
                          <p className="mt-1 type-caption text-muted">None listed</p>
                        ) : (
                          <ul className="mt-2 space-y-1 type-caption text-ink">
                            {person.medicines.map((m) => (
                              <li key={m.id}>
                                <strong>{m.name}</strong>{' '}
                                {m.schedule_note && `· ${formatMedicineLineText(m.schedule_note)}`}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>

                      <div className="rounded-[16px] border border-border-subtle bg-card p-4">
                        <p className="type-caption font-bold text-muted">Today&apos;s doses</p>
                        {!person.link.share_dose_logs ? (
                          <p className="mt-1 type-caption text-muted">Not shared</p>
                        ) : person.todayLogs.length === 0 ? (
                          <p className="mt-1 type-caption text-muted">No doses logged today</p>
                        ) : (
                          <ul className="mt-2 space-y-1 type-caption text-ink">
                            {person.todayLogs.map((l) => (
                              <li key={l.id}>
                                <strong>{l.medicine_name}</strong> — {l.status} ({l.display_time})
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>

                      <div className="rounded-[16px] border border-border-subtle bg-card p-4">
                        <p className="type-caption font-bold text-muted">Health profile</p>
                        {!person.link.share_profile ? (
                          <p className="mt-1 type-caption text-muted">Not shared</p>
                        ) : (
                          <p className="mt-1 type-caption text-ink">
                            {person.allergies && person.allergies.length > 0
                              ? `Allergies: ${person.allergies.join(', ')}`
                              : 'No recorded allergies'}
                          </p>
                        )}
                      </div>

                      <div className="rounded-[16px] border border-border-subtle bg-card p-4">
                        <p className="type-caption font-bold text-muted">Records</p>
                        {!person.link.share_records ? (
                          <p className="mt-1 type-caption text-muted">Not shared</p>
                        ) : (
                          <p className="mt-1 type-caption text-ink">
                            Shared (uploaded records coming in a later phase)
                          </p>
                        )}
                      </div>

                      <div className="rounded-[16px] border border-border-subtle bg-card p-4">
                        <p className="type-caption font-bold text-muted">Vitals (log only)</p>
                        {!person.link.share_vitals ? (
                          <p className="mt-1 type-caption text-muted">Not shared</p>
                        ) : person.recentVitals.length === 0 ? (
                          <p className="mt-1 type-caption text-muted">No recent readings</p>
                        ) : (
                          <ul className="mt-2 space-y-1.5 type-caption text-ink">
                            {person.recentVitals.map((v) => {
                              const parts: string[] = [];
                              if (v.bp_systolic !== null && v.bp_diastolic !== null) {
                                parts.push(`BP ${v.bp_systolic}/${v.bp_diastolic}`);
                              }
                              if (v.blood_sugar_mg_dl !== null) {
                                parts.push(`Sugar ${v.blood_sugar_mg_dl} mg/dL`);
                              }
                              if (v.weight_kg !== null) parts.push(`${v.weight_kg} kg`);
                              if (v.temperature_c !== null) parts.push(`${v.temperature_c} °C`);
                              return (
                                <li key={v.id}>
                                  <strong>{parts.join(' · ')}</strong>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </div>

                      <div className="rounded-[16px] border border-border-subtle bg-card p-4">
                        <p className="type-caption font-bold text-muted">Alerts</p>
                        {!person.link.share_alerts ? (
                          <p className="mt-1 type-caption text-muted">Not shared</p>
                        ) : person.sharedAlerts.length === 0 ? (
                          <p className="mt-1 type-caption text-muted">No active alerts</p>
                        ) : (
                          <ul className="mt-2 space-y-1.5 type-caption text-ink">
                            {person.sharedAlerts.map((a) => (
                              <li key={a.id}>
                                <strong>{a.title}</strong>
                                {a.detail ? ` — ${a.detail}` : ''}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
