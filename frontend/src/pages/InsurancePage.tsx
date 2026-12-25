import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ExternalLink, FileText, MapPin, Plus, RefreshCw, Shield, Trash2 } from 'lucide-react';
import { useDemoFamily } from '../context/DemoFamilyContext';
import { useAuth } from '../context/AuthContext';
import { useAppSettings } from '../context/AppSettingsContext';
import { supabase } from '../lib/supabase';
import {
  isSessionExpiredError,
  toPlainServiceError,
  withTimeout,
} from '../lib/plainErrors';
import {
  buildInsurerHospitalSearchUrl,
  buildNearbyHospitalsMapsUrl,
  CLAIM_STATUS_LABELS,
  extractPolicyLast4,
  findOfficialHospitalLocator,
  formatMaskedPolicyNumber,
  loadDemoClaims,
  loadDemoPolicies,
  OFFICIAL_ELIGIBILITY_LINKS,
  OFFICIAL_HOSPITAL_LOCATORS,
  POLICY_TYPE_LABELS,
  saveDemoClaims,
  saveDemoPolicies,
  type ClaimStatus,
  type InsuranceClaim,
  type InsurancePolicy,
  type PolicyType,
} from '../lib/insuranceStore';

function todayDateKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function claimStatusStyle(status: ClaimStatus): string {
  if (status === 'approved') return 'bg-safe-bg text-safe-fg';
  if (status === 'rejected') return 'bg-danger-bg text-danger-fg';
  if (status === 'in_review' || status === 'partially_approved') {
    return 'bg-caution-bg text-caution-fg';
  }
  return 'bg-unknown-bg text-unknown-fg';
}

export function InsurancePage() {
  const { isSignedInMode, activeProfile } = useDemoFamily();
  const { user, handleSessionExpired } = useAuth();
  const { announce } = useAppSettings();

  const [demoPolicies, setDemoPolicies] = useState<InsurancePolicy[]>(() => loadDemoPolicies());
  const [demoClaims, setDemoClaims] = useState<InsuranceClaim[]>(() => loadDemoClaims());

  const [signedInPolicies, setSignedInPolicies] = useState<InsurancePolicy[]>([]);
  const [signedInClaims, setSignedInClaims] = useState<InsuranceClaim[]>([]);

  const [loading, setLoading] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [savingClaim, setSavingClaim] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Policy form
  const [memberLabel, setMemberLabel] = useState('Self');
  const [insurerName, setInsurerName] = useState('');
  const [planName, setPlanName] = useState('');
  const [policyType, setPolicyType] = useState<PolicyType>('private');
  const [policyLast4, setPolicyLast4] = useState('');
  const [validUntil, setValidUntil] = useState('');
  const [helplinePhone, setHelplinePhone] = useState('');
  const [policyNotes, setPolicyNotes] = useState('');

  // Claim form
  const [claimPolicyId, setClaimPolicyId] = useState('');
  const [claimTitle, setClaimTitle] = useState('');
  const [hospitalOrProvider, setHospitalOrProvider] = useState('');
  const [submittedDate, setSubmittedDate] = useState(() => todayDateKey());
  const [amountInr, setAmountInr] = useState('');
  const [claimStatus, setClaimStatus] = useState<ClaimStatus>('submitted');
  const [claimNotes, setClaimNotes] = useState('');

  // Find hospitals card state
  const [selectedInsurerForHospitals, setSelectedInsurerForHospitals] = useState('');
  const [nearbyLoading, setNearbyLoading] = useState(false);
  const [nearbyNotice, setNearbyNotice] = useState<string | null>(null);

  const policies = isSignedInMode ? signedInPolicies : demoPolicies;
  const claims = isSignedInMode ? signedInClaims : demoClaims;

  useEffect(() => {
    if (!claimPolicyId && policies.length > 0) {
      setClaimPolicyId(policies[0].id);
    }
  }, [claimPolicyId, policies]);

  useEffect(() => {
    if (!selectedInsurerForHospitals && policies.length > 0) {
      setSelectedInsurerForHospitals(policies[0].insurerName);
    }
  }, [selectedInsurerForHospitals, policies]);

  const matchedHospitalLocator = findOfficialHospitalLocator(selectedInsurerForHospitals);

  const handleOpenNearbyHospitals = () => {
    setNearbyNotice(null);
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      window.open(buildNearbyHospitalsMapsUrl(null), '_blank', 'noopener,noreferrer');
      return;
    }

    setNearbyLoading(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setNearbyLoading(false);
        const url = buildNearbyHospitalsMapsUrl({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
        });
        window.open(url, '_blank', 'noopener,noreferrer');
      },
      () => {
        setNearbyLoading(false);
        setNearbyNotice(
          'Location was not shared. Opened general nearby hospitals search in Google Maps.',
        );
        window.open(buildNearbyHospitalsMapsUrl(null), '_blank', 'noopener,noreferrer');
      },
      { maximumAge: 60_000, timeout: 8000 },
    );
  };

  const loadSignedInInsurance = useCallback(async () => {
    if (!isSignedInMode || !supabase || !user) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const [{ data: polRows, error: polErr }, { data: clRows, error: clErr }] = await withTimeout(
        Promise.all([
          supabase
            .from('insurance_policies')
            .select(
              'id, member_label, insurer_name, plan_name, policy_type, policy_number_last4, valid_until, helpline_phone, notes',
            )
            .eq('patient_user_id', user.id)
            .order('created_at', { ascending: false }),
          supabase
            .from('insurance_claims')
            .select(
              'id, policy_id, claim_title, hospital_or_provider, submitted_date, amount_inr, status, notes',
            )
            .eq('patient_user_id', user.id)
            .order('submitted_date', { ascending: false }),
        ]),
        12000,
      );

      const firstErr = polErr || clErr;
      if (firstErr) {
        if (isSessionExpiredError(firstErr)) void handleSessionExpired();
        setErrorMsg(toPlainServiceError(firstErr, 'database'));
        return;
      }

      setSignedInPolicies(
        (polRows ?? []).map((p) => ({
          id: String(p.id),
          memberLabel: String(p.member_label || 'Self'),
          insurerName: String(p.insurer_name),
          planName: String(p.plan_name || ''),
          policyType: (p.policy_type as PolicyType) || 'private',
          policyNumberLast4: extractPolicyLast4(String(p.policy_number_last4 || '')),
          validUntil: p.valid_until ? String(p.valid_until) : '',
          helplinePhone: String(p.helpline_phone || ''),
          notes: String(p.notes || ''),
        })),
      );

      setSignedInClaims(
        (clRows ?? []).map((c) => ({
          id: String(c.id),
          policyId: String(c.policy_id),
          claimTitle: String(c.claim_title),
          hospitalOrProvider: String(c.hospital_or_provider || ''),
          submittedDate: String(c.submitted_date),
          amountInr: c.amount_inr !== null ? Number(c.amount_inr) : null,
          status: (c.status as ClaimStatus) || 'draft',
          notes: String(c.notes || ''),
        })),
      );
    } catch (err) {
      setErrorMsg(toPlainServiceError(err, 'database'));
    } finally {
      setLoading(false);
    }
  }, [isSignedInMode, user, handleSessionExpired]);

  useEffect(() => {
    void loadSignedInInsurance();
  }, [loadSignedInInsurance]);

  const handleAddPolicy = async (event: FormEvent) => {
    event.preventDefault();
    setErrorMsg(null);
    setStatusMsg(null);

    const safeLast4 = extractPolicyLast4(policyLast4);
    if (!insurerName.trim()) {
      setErrorMsg('Enter the insurer or scheme name.');
      return;
    }
    if (!safeLast4) {
      setErrorMsg('Enter the last 1 to 4 letters or digits of the policy number.');
      return;
    }

    if (isSignedInMode && supabase && user) {
      setSavingPolicy(true);
      try {
        const { error } = await withTimeout(
          supabase.from('insurance_policies').insert({
            patient_user_id: user.id,
            member_label: memberLabel.trim() || 'Self',
            insurer_name: insurerName.trim(),
            plan_name: planName.trim(),
            policy_type: policyType,
            policy_number_last4: safeLast4,
            valid_until: validUntil || null,
            helpline_phone: helplinePhone.trim(),
            notes: policyNotes.trim().slice(0, 500),
          }),
          12000,
        );
        if (error) {
          if (isSessionExpiredError(error)) void handleSessionExpired();
          setErrorMsg(toPlainServiceError(error, 'database'));
          return;
        }
        await loadSignedInInsurance();
      } catch (err) {
        setErrorMsg(toPlainServiceError(err, 'database'));
        return;
      } finally {
        setSavingPolicy(false);
      }
    } else {
      const next: InsurancePolicy = {
        id: `pol-${Date.now()}`,
        memberLabel: memberLabel.trim() || activeProfile.fullName,
        insurerName: insurerName.trim(),
        planName: planName.trim(),
        policyType,
        policyNumberLast4: safeLast4,
        validUntil,
        helplinePhone: helplinePhone.trim(),
        notes: policyNotes.trim().slice(0, 500),
      };
      const updated = [next, ...demoPolicies];
      setDemoPolicies(updated);
      saveDemoPolicies(updated);
      setClaimPolicyId(next.id);
    }

    setInsurerName('');
    setPlanName('');
    setPolicyLast4('');
    setValidUntil('');
    setHelplinePhone('');
    setPolicyNotes('');
    setStatusMsg(`Saved policy ending in ${safeLast4}. Only the last 4 characters are stored.`);
    announce('Insurance policy saved.');
  };

  const handleDeletePolicy = async (policyId: string) => {
    setErrorMsg(null);
    setStatusMsg(null);

    if (isSignedInMode && supabase && user) {
      try {
        const { error } = await withTimeout(
          supabase
            .from('insurance_policies')
            .delete()
            .eq('id', policyId)
            .eq('patient_user_id', user.id),
          12000,
        );
        if (error) {
          if (isSessionExpiredError(error)) void handleSessionExpired();
          setErrorMsg(toPlainServiceError(error, 'database'));
          return;
        }
        await loadSignedInInsurance();
      } catch (err) {
        setErrorMsg(toPlainServiceError(err, 'database'));
        return;
      }
    } else {
      const nextPolicies = demoPolicies.filter((p) => p.id !== policyId);
      const nextClaims = demoClaims.filter((c) => c.policyId !== policyId);
      setDemoPolicies(nextPolicies);
      setDemoClaims(nextClaims);
      saveDemoPolicies(nextPolicies);
      saveDemoClaims(nextClaims);
    }

    setStatusMsg('Removed insurance policy and any linked claims.');
  };

  const handleAddClaim = async (event: FormEvent) => {
    event.preventDefault();
    setErrorMsg(null);
    setStatusMsg(null);

    if (!claimPolicyId) {
      setErrorMsg('Add a policy first before recording a claim.');
      return;
    }
    if (!claimTitle.trim()) {
      setErrorMsg('Enter a short claim description.');
      return;
    }

    const parsedAmount = amountInr.trim() ? Number(amountInr) : null;
    if (parsedAmount !== null && (!Number.isFinite(parsedAmount) || parsedAmount < 0)) {
      setErrorMsg('Claim amount must be 0 or higher.');
      return;
    }

    if (isSignedInMode && supabase && user) {
      setSavingClaim(true);
      try {
        const { error } = await withTimeout(
          supabase.from('insurance_claims').insert({
            patient_user_id: user.id,
            policy_id: claimPolicyId,
            claim_title: claimTitle.trim(),
            hospital_or_provider: hospitalOrProvider.trim(),
            submitted_date: submittedDate || todayDateKey(),
            amount_inr: parsedAmount,
            status: claimStatus,
            notes: claimNotes.trim().slice(0, 500),
          }),
          12000,
        );
        if (error) {
          if (isSessionExpiredError(error)) void handleSessionExpired();
          setErrorMsg(toPlainServiceError(error, 'database'));
          return;
        }
        await loadSignedInInsurance();
      } catch (err) {
        setErrorMsg(toPlainServiceError(err, 'database'));
        return;
      } finally {
        setSavingClaim(false);
      }
    } else {
      const next: InsuranceClaim = {
        id: `claim-${Date.now()}`,
        policyId: claimPolicyId,
        claimTitle: claimTitle.trim(),
        hospitalOrProvider: hospitalOrProvider.trim(),
        submittedDate: submittedDate || todayDateKey(),
        amountInr: parsedAmount,
        status: claimStatus,
        notes: claimNotes.trim().slice(0, 500),
      };
      const updated = [next, ...demoClaims];
      setDemoClaims(updated);
      saveDemoClaims(updated);
    }

    setClaimTitle('');
    setHospitalOrProvider('');
    setAmountInr('');
    setClaimNotes('');
    setStatusMsg('Saved insurance claim note.');
    announce('Insurance claim saved.');
  };

  const handleUpdateClaimStatus = async (claimId: string, nextStatus: ClaimStatus) => {
    setErrorMsg(null);
    if (isSignedInMode && supabase && user) {
      try {
        const { error } = await withTimeout(
          supabase
            .from('insurance_claims')
            .update({ status: nextStatus })
            .eq('id', claimId)
            .eq('patient_user_id', user.id),
          12000,
        );
        if (error) {
          if (isSessionExpiredError(error)) void handleSessionExpired();
          setErrorMsg(toPlainServiceError(error, 'database'));
          return;
        }
        setSignedInClaims((prev) =>
          prev.map((c) => (c.id === claimId ? { ...c, status: nextStatus } : c)),
        );
      } catch (err) {
        setErrorMsg(toPlainServiceError(err, 'database'));
      }
    } else {
      const updated = demoClaims.map((c) =>
        c.id === claimId ? { ...c, status: nextStatus } : c,
      );
      setDemoClaims(updated);
      saveDemoClaims(updated);
    }
  };

  const handleDeleteClaim = async (claimId: string) => {
    setErrorMsg(null);
    if (isSignedInMode && supabase && user) {
      try {
        const { error } = await withTimeout(
          supabase
            .from('insurance_claims')
            .delete()
            .eq('id', claimId)
            .eq('patient_user_id', user.id),
          12000,
        );
        if (error) {
          if (isSessionExpiredError(error)) void handleSessionExpired();
          setErrorMsg(toPlainServiceError(error, 'database'));
          return;
        }
        setSignedInClaims((prev) => prev.filter((c) => c.id !== claimId));
      } catch (err) {
        setErrorMsg(toPlainServiceError(err, 'database'));
      }
    } else {
      const updated = demoClaims.filter((c) => c.id !== claimId);
      setDemoClaims(updated);
      saveDemoClaims(updated);
    }
    setStatusMsg('Removed claim note.');
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="type-display text-ink">Insurance tracker</h1>
          <p className="mt-2 max-w-[62ch] type-body text-muted">
            Keep a personal checklist of health policies, claim statuses, and official government
            scheme eligibility portals.
          </p>
        </div>

        {isSignedInMode && (
          <button
            type="button"
            onClick={() => void loadSignedInInsurance()}
            disabled={loading}
            className="inline-flex min-h-[48px] items-center gap-2 rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink hover:bg-subtle"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Refresh</span>
          </button>
        )}
      </div>

      {/* Policy number privacy rule */}
      <section
        aria-label="Policy number privacy notice"
        className="flex items-start gap-3 rounded-[24px] border border-border-subtle bg-subtle p-5"
      >
        <Shield className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
        <p className="max-w-[66ch] type-caption text-ink">
          <strong>Store only the last 4 characters of a policy number.</strong> Never enter your
          full policy number, Aadhaar number, or bank details here. Paracetamol keeps only the last
          4 letters or digits for your own reference and never checks eligibility or submits claims
          for you.
        </p>
      </section>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-[20px] border border-danger-fg/30 bg-danger-bg p-4 type-caption font-bold text-danger-fg"
        >
          {errorMsg}
        </div>
      )}

      {statusMsg && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-[20px] border border-safe-fg/30 bg-safe-bg p-4 type-caption font-bold text-safe-fg"
        >
          {statusMsg}
        </div>
      )}

      {/* Find hospitals for my insurance */}
      <section
        aria-labelledby="find-hospitals-heading"
        className="rounded-[28px] border border-border-subtle bg-card p-5 sm:p-8 space-y-4"
      >
        <div className="space-y-1">
          <h2 id="find-hospitals-heading" className="type-heading text-ink">
            Find hospitals for my insurance
          </h2>
          <p className="max-w-[62ch] type-caption text-muted">
            Check your insurer's official hospital list or look up nearby hospitals on Google
            Maps.
          </p>
        </div>

        <div className="max-w-md space-y-1.5">
          <label
            htmlFor="hospital-insurer-select"
            className="block type-caption font-bold text-ink"
          >
            Choose your insurer or scheme
          </label>
          <select
            id="hospital-insurer-select"
            value={selectedInsurerForHospitals}
            onChange={(e) => setSelectedInsurerForHospitals(e.target.value)}
            className="min-h-[48px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
          >
            <option value="">Pick an insurer or scheme</option>
            {policies.length > 0 && (
              <optgroup label="Your saved policies">
                {policies.map((pol) => (
                  <option key={pol.id} value={pol.insurerName}>
                    {pol.insurerName}
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label="Common schemes and insurers">
              {OFFICIAL_HOSPITAL_LOCATORS.map((item) => (
                <option key={item.id} value={item.name}>
                  {item.name}
                </option>
              ))}
            </optgroup>
          </select>
        </div>

        {!selectedInsurerForHospitals && (
          <p className="type-caption text-muted">
            Pick an insurer or scheme above to check its hospital list.
          </p>
        )}

        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
          {selectedInsurerForHospitals &&
            (matchedHospitalLocator ? (
              <a
                href={matchedHospitalLocator.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[52px] items-center justify-center gap-2 rounded-full bg-primary px-5 type-caption font-bold text-on-primary no-underline hover:bg-primary-hover"
              >
                <ExternalLink className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Open official hospital list</span>
              </a>
            ) : (
              <a
                href={buildInsurerHospitalSearchUrl(selectedInsurerForHospitals)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[52px] items-center justify-center gap-2 rounded-full bg-primary px-5 type-caption font-bold text-on-primary no-underline hover:bg-primary-hover"
              >
                <ExternalLink className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Search on the insurer's website</span>
              </a>
            ))}

          <button
            type="button"
            onClick={handleOpenNearbyHospitals}
            disabled={nearbyLoading}
            className="inline-flex min-h-[52px] items-center justify-center gap-2 rounded-full border border-border-subtle bg-canvas px-5 type-caption font-bold text-ink hover:bg-subtle disabled:opacity-50"
          >
            <MapPin className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            <span>{nearbyLoading ? 'Opening map...' : 'Hospitals near me'}</span>
          </button>
        </div>

        {nearbyNotice && (
          <p
            role="status"
            aria-live="polite"
            className="rounded-[16px] border border-border-subtle bg-subtle px-4 py-3 type-caption font-bold text-ink"
          >
            {nearbyNotice}
          </p>
        )}

        <p className="rounded-[16px] border border-border-subtle bg-canvas p-4 type-caption text-muted">
          Hospital lists change. Call the hospital and your insurer to confirm cashless treatment
          before you go.
        </p>
      </section>

      {/* Policies section */}
      <section
        aria-labelledby="policies-heading"
        className="rounded-[28px] border border-border-subtle bg-card p-6 sm:p-8 space-y-6"
      >
        <div>
          <h2 id="policies-heading" className="type-heading text-ink">
            Your policies ({policies.length})
          </h2>
          <p className="mt-1 type-caption text-muted">
            Policy numbers are stored as last 4 characters only and displayed masked.
          </p>
        </div>

        {policies.length > 0 && (
          <ul className="grid gap-3 md:grid-cols-2">
            {policies.map((pol) => (
              <li
                key={pol.id}
                className="flex flex-col justify-between gap-4 rounded-[20px] border border-border-subtle bg-canvas p-5"
              >
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="rounded-full bg-subtle px-3 py-1 type-caption font-bold text-ink">
                      {POLICY_TYPE_LABELS[pol.policyType]}
                    </span>
                    <span className="type-caption font-bold text-primary">
                      {formatMaskedPolicyNumber(pol.policyNumberLast4)}
                    </span>
                  </div>
                  <h3 className="type-heading text-ink">{pol.insurerName}</h3>
                  {pol.planName && <p className="type-body text-ink">{pol.planName}</p>}
                  <p className="type-caption text-muted">Covered: {pol.memberLabel}</p>
                  {pol.validUntil && (
                    <p className="type-caption text-muted">Valid until: {pol.validUntil}</p>
                  )}
                  {pol.helplinePhone && (
                    <p className="type-caption text-muted">Helpline: {pol.helplinePhone}</p>
                  )}
                  {pol.notes && <p className="type-caption text-muted">Note: {pol.notes}</p>}
                </div>

                <div className="border-t border-border-subtle pt-3">
                  <button
                    type="button"
                    onClick={() => void handleDeletePolicy(pol.id)}
                    className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-muted hover:bg-subtle hover:text-ink"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                    <span>Remove policy</span>
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}

        <form onSubmit={handleAddPolicy} className="space-y-4 border-t border-border-subtle pt-5">
          <h3 className="type-body font-bold text-ink">Add a policy</h3>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="ins-member" className="block type-caption font-bold text-ink">
                Family member covered
              </label>
              <input
                id="ins-member"
                type="text"
                required
                maxLength={80}
                value={memberLabel}
                onChange={(e) => setMemberLabel(e.target.value)}
                placeholder="Self or Family"
                className="mt-1.5 min-h-[52px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
              />
            </div>

            <div>
              <label htmlFor="ins-type" className="block type-caption font-bold text-ink">
                Policy type
              </label>
              <select
                id="ins-type"
                value={policyType}
                onChange={(e) => setPolicyType(e.target.value as PolicyType)}
                className="mt-1.5 min-h-[52px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
              >
                {Object.entries(POLICY_TYPE_LABELS).map(([val, label]) => (
                  <option key={val} value={val}>
                    {label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="ins-name" className="block type-caption font-bold text-ink">
                Insurer or scheme name
              </label>
              <input
                id="ins-name"
                type="text"
                required
                maxLength={120}
                value={insurerName}
                onChange={(e) => setInsurerName(e.target.value)}
                placeholder="Example Health Insurance"
                className="mt-1.5 min-h-[52px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
              />
            </div>

            <div>
              <label htmlFor="ins-plan" className="block type-caption font-bold text-ink">
                Plan name (optional)
              </label>
              <input
                id="ins-plan"
                type="text"
                maxLength={120}
                value={planName}
                onChange={(e) => setPlanName(e.target.value)}
                placeholder="Family Floater"
                className="mt-1.5 min-h-[52px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
              />
            </div>

            <div>
              <label htmlFor="ins-last4" className="block type-caption font-bold text-ink">
                Last 4 characters of policy number ONLY
              </label>
              <input
                id="ins-last4"
                type="text"
                required
                maxLength={4}
                autoComplete="off"
                value={policyLast4}
                onChange={(e) => setPolicyLast4(extractPolicyLast4(e.target.value))}
                placeholder="4821"
                className="mt-1.5 min-h-[52px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body font-bold tracking-widest text-ink"
              />
              <p className="mt-1 type-caption text-muted">
                Enter only the last 4 letters or numbers. Never enter your full policy number.
              </p>
            </div>

            <div>
              <label htmlFor="ins-valid" className="block type-caption font-bold text-ink">
                Valid until (optional)
              </label>
              <input
                id="ins-valid"
                type="date"
                value={validUntil}
                onChange={(e) => setValidUntil(e.target.value)}
                className="mt-1.5 min-h-[52px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
              />
            </div>

            <div>
              <label htmlFor="ins-phone" className="block type-caption font-bold text-ink">
                Insurer helpline (optional)
              </label>
              <input
                id="ins-phone"
                type="text"
                maxLength={40}
                value={helplinePhone}
                onChange={(e) => setHelplinePhone(e.target.value)}
                placeholder="1800-..."
                className="mt-1.5 min-h-[52px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
              />
            </div>

            <div>
              <label htmlFor="ins-notes" className="block type-caption font-bold text-ink">
                Notes (optional)
              </label>
              <input
                id="ins-notes"
                type="text"
                maxLength={500}
                value={policyNotes}
                onChange={(e) => setPolicyNotes(e.target.value)}
                placeholder="Cashless TPA desk notes"
                className="mt-1.5 min-h-[52px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={savingPolicy}
            className="inline-flex min-h-[56px] items-center gap-2 rounded-full bg-primary px-6 type-body font-bold text-on-primary hover:bg-primary-hover disabled:opacity-50"
          >
            <Plus className="h-5 w-5" aria-hidden="true" />
            <span>{savingPolicy ? 'Saving policy...' : 'Save policy (last 4 only)'}</span>
          </button>
        </form>
      </section>

      {/* Claims tracker */}
      <section
        aria-labelledby="claims-heading"
        className="rounded-[28px] border border-border-subtle bg-card p-6 sm:p-8 space-y-6"
      >
        <div>
          <h2 id="claims-heading" className="type-heading text-ink">
            Claim log ({claims.length})
          </h2>
          <p className="mt-1 type-caption text-muted">
            Track your own reimbursement or cashless claim notes and update their status.
          </p>
        </div>

        {claims.length > 0 && (
          <ul className="space-y-3">
            {claims.map((claim) => {
              const linkedPol = policies.find((p) => p.id === claim.policyId);
              return (
                <li
                  key={claim.id}
                  className="rounded-[20px] border border-border-subtle bg-canvas p-5 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <FileText className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
                        <h3 className="type-body font-bold text-ink">{claim.claimTitle}</h3>
                        <span
                          className={`rounded-full px-3 py-0.5 type-caption font-bold ${claimStatusStyle(
                            claim.status,
                          )}`}
                        >
                          {CLAIM_STATUS_LABELS[claim.status]}
                        </span>
                      </div>
                      <p className="type-caption text-muted">
                        {linkedPol
                          ? `${linkedPol.insurerName} (${formatMaskedPolicyNumber(
                              linkedPol.policyNumberLast4,
                            )})`
                          : 'Policy'}{' '}
                        · Submitted {claim.submittedDate}
                        {claim.hospitalOrProvider ? ` · ${claim.hospitalOrProvider}` : ''}
                        {claim.amountInr !== null
                          ? ` · INR ${claim.amountInr.toLocaleString('en-IN')}`
                          : ''}
                      </p>
                      {claim.notes && <p className="type-caption text-muted">Note: {claim.notes}</p>}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <label className="sr-only" htmlFor={`claim-status-${claim.id}`}>
                        Claim status for {claim.claimTitle}
                      </label>
                      <select
                        id={`claim-status-${claim.id}`}
                        value={claim.status}
                        onChange={(e) =>
                          void handleUpdateClaimStatus(claim.id, e.target.value as ClaimStatus)
                        }
                        className="min-h-[48px] rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink"
                      >
                        {Object.entries(CLAIM_STATUS_LABELS).map(([val, label]) => (
                          <option key={val} value={val}>
                            {label}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => void handleDeleteClaim(claim.id)}
                        className="inline-flex min-h-[48px] items-center gap-1 rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-muted hover:bg-subtle hover:text-ink"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                        <span>Remove</span>
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {policies.length === 0 ? (
          <p className="type-caption text-muted border-t border-border-subtle pt-4">
            Add a policy above before recording a claim.
          </p>
        ) : (
          <form onSubmit={handleAddClaim} className="space-y-4 border-t border-border-subtle pt-5">
            <h3 className="type-body font-bold text-ink">Record a claim</h3>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="claim-policy" className="block type-caption font-bold text-ink">
                  Policy
                </label>
                <select
                  id="claim-policy"
                  value={claimPolicyId}
                  onChange={(e) => setClaimPolicyId(e.target.value)}
                  className="mt-1.5 min-h-[52px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
                >
                  {policies.map((pol) => (
                    <option key={pol.id} value={pol.id}>
                      {pol.insurerName} ({formatMaskedPolicyNumber(pol.policyNumberLast4)})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="claim-title" className="block type-caption font-bold text-ink">
                  Claim description
                </label>
                <input
                  id="claim-title"
                  type="text"
                  required
                  maxLength={140}
                  value={claimTitle}
                  onChange={(e) => setClaimTitle(e.target.value)}
                  placeholder="Hospitalization or outpatient bill"
                  className="mt-1.5 min-h-[52px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
                />
              </div>

              <div>
                <label htmlFor="claim-hospital" className="block type-caption font-bold text-ink">
                  Hospital or clinic (optional)
                </label>
                <input
                  id="claim-hospital"
                  type="text"
                  maxLength={140}
                  value={hospitalOrProvider}
                  onChange={(e) => setHospitalOrProvider(e.target.value)}
                  placeholder="City Hospital"
                  className="mt-1.5 min-h-[52px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
                />
              </div>

              <div>
                <label htmlFor="claim-date" className="block type-caption font-bold text-ink">
                  Submitted date
                </label>
                <input
                  id="claim-date"
                  type="date"
                  required
                  value={submittedDate}
                  onChange={(e) => setSubmittedDate(e.target.value)}
                  className="mt-1.5 min-h-[52px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
                />
              </div>

              <div>
                <label htmlFor="claim-amount" className="block type-caption font-bold text-ink">
                  Claim amount in INR (optional)
                </label>
                <input
                  id="claim-amount"
                  type="number"
                  min={0}
                  step="1"
                  value={amountInr}
                  onChange={(e) => setAmountInr(e.target.value)}
                  placeholder="4500"
                  className="mt-1.5 min-h-[52px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
                />
              </div>

              <div>
                <label htmlFor="claim-status" className="block type-caption font-bold text-ink">
                  Status
                </label>
                <select
                  id="claim-status"
                  value={claimStatus}
                  onChange={(e) => setClaimStatus(e.target.value as ClaimStatus)}
                  className="mt-1.5 min-h-[52px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
                >
                  {Object.entries(CLAIM_STATUS_LABELS).map(([val, label]) => (
                    <option key={val} value={val}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="claim-notes" className="block type-caption font-bold text-ink">
                  Notes (optional)
                </label>
                <input
                  id="claim-notes"
                  type="text"
                  maxLength={500}
                  value={claimNotes}
                  onChange={(e) => setClaimNotes(e.target.value)}
                  placeholder="Receipt folder and follow-up date"
                  className="mt-1.5 min-h-[52px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={savingClaim}
              className="inline-flex min-h-[56px] items-center gap-2 rounded-full bg-primary px-6 type-body font-bold text-on-primary hover:bg-primary-hover disabled:opacity-50"
            >
              <Plus className="h-5 w-5" aria-hidden="true" />
              <span>{savingClaim ? 'Saving claim...' : 'Save claim note'}</span>
            </button>
          </form>
        )}
      </section>

      {/* Official eligibility information links */}
      <section
        aria-labelledby="eligibility-links-heading"
        className="rounded-[28px] border border-border-subtle bg-subtle p-6 sm:p-8 space-y-4"
      >
        <div>
          <h2 id="eligibility-links-heading" className="type-heading text-ink">
            Official health scheme eligibility information
          </h2>
          <p className="mt-1.5 max-w-[64ch] type-caption text-ink">
            Always verify eligibility directly on official government websites. Paracetamol does not
            check eligibility or submit applications.
          </p>
        </div>

        <ul className="grid gap-3 md:grid-cols-2">
          {OFFICIAL_ELIGIBILITY_LINKS.map((item) => (
            <li key={item.id}>
              <a
                href={item.url}
                target="_blank"
                rel="noopener noreferrer"
                className="flex h-full min-h-[96px] items-start justify-between gap-3 rounded-[20px] border border-border-subtle bg-card p-5 text-left no-underline hover:bg-canvas"
              >
                <span className="space-y-1">
                  <span className="block type-caption font-bold text-primary">
                    {item.authority}
                  </span>
                  <span className="block type-body font-bold text-ink">{item.title}</span>
                  <span className="block type-caption text-muted">{item.description}</span>
                </span>
                <ExternalLink className="mt-1 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
              </a>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
