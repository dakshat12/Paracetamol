import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  Calendar,
  Check,
  HelpCircle,
  Package,
  ShieldAlert,
} from 'lucide-react';
import { useDemoFamily } from '../../context/DemoFamilyContext';
import { useSafetyCheck } from '../../context/SafetyCheckContext';
import { useAuth } from '../../context/AuthContext';
import { supabase } from '../../lib/supabase';
import {
  getStockStatus,
  INVENTORY_UPDATED_EVENT,
  loadDemoInventory,
} from '../../lib/inventoryStore';
import { formatIstDateTime } from '../../lib/appointmentsExport';

export function SafetyContextCard() {
  const { activeProfile } = useDemoFamily();
  const { result, isLoading } = useSafetyCheck();

  const status = result?.status ?? 'grey';
  const warningCount = (result?.reasons ?? []).filter(
    (r) => r.severity === 'red' || r.severity === 'yellow',
  ).length;

  const tone =
    status === 'red'
      ? {
          dot: 'bg-danger-fg',
          iconColor: 'text-danger-fg',
          label: 'Red · Clash',
          Icon: ShieldAlert,
        }
      : status === 'yellow'
        ? {
            dot: 'bg-caution-fg',
            iconColor: 'text-caution-fg',
            label: 'Yellow · Check',
            Icon: AlertTriangle,
          }
        : status === 'green'
          ? {
              dot: 'bg-safe-fg',
              iconColor: 'text-safe-fg',
              label: 'Green · Checked',
              Icon: Check,
            }
          : {
              dot: 'bg-unknown-fg',
              iconColor: 'text-unknown-fg',
              label: 'Grey · Unchecked',
              Icon: HelpCircle,
            };

  return (
    <section
      aria-labelledby="ctx-safety-heading"
      className="space-y-3 rounded-[24px] border border-border-subtle bg-card p-5 text-ink"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 id="ctx-safety-heading" className="type-caption font-semibold text-ink">
          Safety status · {activeProfile.shortName}
        </h2>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border-subtle bg-card px-2.5 py-0.5 text-[12px] font-semibold text-ink">
          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${tone.dot}`} aria-hidden="true" />
          <tone.Icon className={`h-3.5 w-3.5 shrink-0 ${tone.iconColor}`} aria-hidden="true" />
          <span>{isLoading ? 'Checking' : tone.label}</span>
        </span>
      </div>

      <p className="type-body text-muted">
        {isLoading
          ? 'Checking saved medicines against fixed rules.'
          : result?.message || 'Could not check medicines right now.'}
      </p>

      {warningCount > 0 && (
        <p className="inline-flex items-center gap-2 type-caption font-semibold text-ink">
          <span className={`h-1.5 w-1.5 rounded-full ${tone.dot}`} aria-hidden="true" />
          <span>
            {warningCount} {warningCount === 1 ? 'warning' : 'warnings'} found
          </span>
        </p>
      )}

      <Link
        to="/app/safety"
        className="inline-flex min-h-[48px] w-full items-center justify-center rounded-[12px] border border-border-subtle bg-subtle/60 px-4 type-caption font-semibold text-ink no-underline hover:bg-subtle"
      >
        Open Safety check
      </Link>
    </section>
  );
}

export function LowStockContextCard() {
  const { activeProfile, isSignedInMode } = useDemoFamily();
  const { user } = useAuth();
  const userId = user?.id ?? null;

  const [signedInLow, setSignedInLow] = useState<
    { id: string; medicineName: string; quantityOnHand: number; unitLabel: string }[]
  >([]);
  const [demoTick, setDemoTick] = useState(0);

  useEffect(() => {
    const syncStock = () => {
      if (!isSignedInMode) {
        setDemoTick((n) => n + 1);
        return;
      }
      if (!userId || !supabase) {
        setSignedInLow([]);
        return;
      }
      void supabase
        .from('medicine_inventory')
        .select('id, medicine_name, quantity_on_hand, unit_label, refill_threshold')
        .eq('patient_user_id', userId)
        .order('medicine_name', { ascending: true })
        .then(({ data }) => {
          if (!Array.isArray(data)) return;
          setSignedInLow(
            data
              .filter((row) => Number(row.quantity_on_hand) <= Number(row.refill_threshold))
              .map((row) => ({
                id: String(row.id),
                medicineName: String(row.medicine_name),
                quantityOnHand: Number(row.quantity_on_hand),
                unitLabel: String(row.unit_label || 'tablets'),
              })),
          );
        });
    };

    syncStock();
    window.addEventListener(INVENTORY_UPDATED_EVENT, syncStock);
    return () => window.removeEventListener(INVENTORY_UPDATED_EVENT, syncStock);
  }, [isSignedInMode, userId]);

  const lowStockItems = useMemo(() => {
    if (isSignedInMode) return signedInLow;
    return loadDemoInventory()
      .filter((item) => item.profileId === activeProfile.id)
      .filter((item) => getStockStatus(item) !== 'ok');
  }, [activeProfile.id, isSignedInMode, signedInLow, demoTick]);

  return (
    <section
      aria-labelledby="ctx-stock-heading"
      className="space-y-3 rounded-[24px] border border-border-subtle bg-card p-5"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 id="ctx-stock-heading" className="flex items-center gap-2 type-caption font-semibold text-ink">
          <Package className="h-4 w-4 text-primary" aria-hidden="true" />
          <span>Refills and stock</span>
        </h2>
        {lowStockItems.length > 0 && (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-border-subtle bg-card px-2.5 py-0.5 text-[12px] font-semibold text-ink">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-caution-fg" aria-hidden="true" />
            <span>{lowStockItems.length} low</span>
          </span>
        )}
      </div>

      {lowStockItems.length === 0 ? (
        <p className="type-caption text-muted">
          No medicines are below refill levels for {activeProfile.shortName}.
        </p>
      ) : (
        <ul className="space-y-2">
          {lowStockItems.slice(0, 3).map((item) => (
            <li
              key={item.id}
              className="flex items-center justify-between gap-2 rounded-[14px] border border-border-subtle bg-subtle/60 px-3.5 py-2.5"
            >
              <span className="type-caption font-semibold text-ink">{item.medicineName}</span>
              <span className="inline-flex items-center gap-1.5 type-caption font-medium text-muted">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-caution-fg" aria-hidden="true" />
                <span>
                  {item.quantityOnHand} {item.unitLabel} left
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}

      <Link
        to="/app/inventory"
        className="inline-flex min-h-[48px] w-full items-center justify-center rounded-[12px] bg-subtle px-4 type-caption font-bold text-ink no-underline hover:bg-canvas"
      >
        Manage refills
      </Link>
    </section>
  );
}

export function NextAppointmentContextCard() {
  const { isSignedInMode } = useDemoFamily();
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const [nextAppt, setNextAppt] = useState<{
    slotStart: string;
    visitType: string;
    status: string;
  } | null>(null);

  useEffect(() => {
    if (!isSignedInMode || !supabase || !userId) {
      setNextAppt(null);
      return;
    }
    let cancelled = false;
    void supabase
      .from('appointments')
      .select('slot_start, visit_type, status')
      .eq('patient_user_id', userId)
      .in('status', ['pending', 'accepted', 'reschedule_suggested'])
      .gte('slot_start', new Date().toISOString())
      .order('slot_start', { ascending: true })
      .limit(1)
      .maybeSingle()
      .then(({ data }) => {
        if (cancelled || !data) return;
        setNextAppt({
          slotStart: String(data.slot_start),
          visitType: String(data.visit_type),
          status: String(data.status),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [isSignedInMode, userId]);

  return (
    <section
      aria-labelledby="ctx-appt-heading"
      className="space-y-3 rounded-[24px] bg-subtle p-5"
    >
      <h2 id="ctx-appt-heading" className="flex items-center gap-2 type-caption font-bold text-ink">
        <Calendar className="h-4 w-4 text-primary" aria-hidden="true" />
        <span>Next appointment</span>
      </h2>

      {nextAppt ? (
        <div className="space-y-1">
          <p className="type-body font-bold text-ink">{formatIstDateTime(nextAppt.slotStart)}</p>
          <p className="type-caption capitalize text-muted">
            {nextAppt.visitType.replace('_', ' ')} · {nextAppt.status.replace('_', ' ')}
          </p>
        </div>
      ) : (
        <p className="type-caption text-muted">
          No upcoming visit booked yet. Browse approved doctors when you need a checkup.
        </p>
      )}

      <Link
        to="/app/appointments"
        className="inline-flex min-h-[48px] w-full items-center justify-center rounded-[12px] bg-card px-4 type-caption font-bold text-ink no-underline hover:bg-canvas"
      >
        {nextAppt ? 'View appointments' : 'Find a doctor'}
      </Link>
    </section>
  );
}
