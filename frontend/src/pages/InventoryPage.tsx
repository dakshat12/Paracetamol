import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Bell,
  Check,
  ExternalLink,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { useDemoFamily } from '../context/DemoFamilyContext';
import { PersonChooser } from '../components/layout/PersonChooser';
import { PageHeaderBand } from '../components/layout/PageHeaderBand';
import { useAuth } from '../context/AuthContext';
import { useAppSettings } from '../context/AppSettingsContext';
import { supabase } from '../lib/supabase';
import {
  isSessionExpiredError,
  toPlainServiceError,
  withTimeout,
} from '../lib/plainErrors';
import {
  estimateDaysRemaining,
  EXTERNAL_PHARMACY_LINKS,
  getStockStatus,
  INVENTORY_UPDATED_EVENT,
  loadDemoInventory,
  saveDemoInventory,
  type InventoryItem,
} from '../lib/inventoryStore';

const UNIT_OPTIONS = ['tablets', 'capsules', 'ml', 'puffs', 'sachets', 'drops'];

export function InventoryPage() {
  const { isSignedInMode, activeProfile } = useDemoFamily();
  const { user, handleSessionExpired } = useAuth();
  const userId = user?.id ?? null;
  const { announce } = useAppSettings();

  const [demoItems, setDemoItems] = useState<InventoryItem[]>(() => loadDemoInventory());
  const [signedInItems, setSignedInItems] = useState<InventoryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [editingStockId, setEditingStockId] = useState<string | null>(null);
  const [editingStockValue, setEditingStockValue] = useState('');

  // New inventory item form
  const [medicineName, setMedicineName] = useState('');
  const [unitLabel, setUnitLabel] = useState('tablets');
  const [quantityOnHand, setQuantityOnHand] = useState('15');
  const [dailyUsage, setDailyUsage] = useState('1');
  const [refillThreshold, setRefillThreshold] = useState('5');
  const [notes, setNotes] = useState('');

  const loadSignedInInventory = useCallback(async () => {
    if (!isSignedInMode || !supabase || !userId) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const { data, error } = await withTimeout(
        supabase
          .from('medicine_inventory')
          .select(
            'id, medicine_name, unit_label, quantity_on_hand, daily_usage, refill_threshold, notes, updated_at',
          )
          .eq('patient_user_id', userId)
          .order('medicine_name', { ascending: true }),
        12000,
      );

      if (error) {
        if (isSessionExpiredError(error)) void handleSessionExpired();
        setErrorMsg(toPlainServiceError(error, 'database'));
        return;
      }

      setSignedInItems(
        (data ?? []).map((row) => ({
          id: String(row.id),
          profileId: userId,
          medicineName: String(row.medicine_name),
          unitLabel: String(row.unit_label || 'tablets'),
          quantityOnHand: Number(row.quantity_on_hand),
          dailyUsage: Number(row.daily_usage),
          refillThreshold: Number(row.refill_threshold),
          notes: String(row.notes || ''),
          updatedAt: String(row.updated_at),
        })),
      );
    } catch (err) {
      setErrorMsg(toPlainServiceError(err, 'database'));
    } finally {
      setLoading(false);
    }
  }, [isSignedInMode, userId, handleSessionExpired]);

  useEffect(() => {
    void loadSignedInInventory();
  }, [loadSignedInInventory]);

  useEffect(() => {
    const handleInventoryUpdated = () => {
      if (isSignedInMode) {
        void loadSignedInInventory();
      } else {
        setDemoItems(loadDemoInventory());
      }
    };
    window.addEventListener(INVENTORY_UPDATED_EVENT, handleInventoryUpdated);
    return () => window.removeEventListener(INVENTORY_UPDATED_EVENT, handleInventoryUpdated);
  }, [isSignedInMode, loadSignedInInventory]);

  const activeItems = useMemo(() => {
    if (isSignedInMode) return signedInItems;
    return demoItems.filter((item) => item.profileId === activeProfile.id);
  }, [isSignedInMode, signedInItems, demoItems, activeProfile.id]);

  const refillNeededItems = useMemo(
    () => activeItems.filter((item) => getStockStatus(item) !== 'ok'),
    [activeItems],
  );

  const handleAddItem = async (event: FormEvent) => {
    event.preventDefault();
    if (activeProfile.isChildManaged) return;

    setErrorMsg(null);
    setStatusMsg(null);

    const cleanedName = medicineName.trim();
    const qty = Number(quantityOnHand);
    const usage = Number(dailyUsage);
    const threshold = Number(refillThreshold);

    if (!cleanedName) {
      setErrorMsg('Enter a medicine name.');
      return;
    }
    if (!Number.isFinite(qty) || qty < 0) {
      setErrorMsg('Quantity on hand must be 0 or higher.');
      return;
    }
    if (!Number.isFinite(usage) || usage < 0) {
      setErrorMsg('Daily usage must be 0 or higher.');
      return;
    }
    if (!Number.isFinite(threshold) || threshold < 0) {
      setErrorMsg('Refill threshold must be 0 or higher.');
      return;
    }

    if (isSignedInMode && supabase && user) {
      setSaving(true);
      try {
        const { error } = await withTimeout(
          supabase.from('medicine_inventory').insert({
            patient_user_id: user.id,
            medicine_name: cleanedName,
            unit_label: unitLabel,
            quantity_on_hand: qty,
            daily_usage: usage,
            refill_threshold: threshold,
            notes: notes.trim().slice(0, 300),
          }),
          12000,
        );

        if (error) {
          if (isSessionExpiredError(error)) void handleSessionExpired();
          setErrorMsg(toPlainServiceError(error, 'database'));
          return;
        }
        await loadSignedInInventory();
      } catch (err) {
        setErrorMsg(toPlainServiceError(err, 'database'));
        return;
      } finally {
        setSaving(false);
      }
    } else {
      const next: InventoryItem = {
        id: `inv-${Date.now()}`,
        profileId: activeProfile.id,
        medicineName: cleanedName,
        unitLabel,
        quantityOnHand: qty,
        dailyUsage: usage,
        refillThreshold: threshold,
        notes: notes.trim().slice(0, 300),
        updatedAt: new Date().toISOString(),
      };
      const updated = [next, ...demoItems];
      setDemoItems(updated);
      saveDemoInventory(updated);
    }

    setMedicineName('');
    setQuantityOnHand('15');
    setDailyUsage('1');
    setRefillThreshold('5');
    setNotes('');
    setStatusMsg(`Saved ${cleanedName} to medicine inventory.`);
    announce(`Saved ${cleanedName} to inventory.`);
    window.dispatchEvent(new CustomEvent(INVENTORY_UPDATED_EVENT));
  };

  const handleSetStock = async (item: InventoryItem, rawQty: number) => {
    if (activeProfile.isChildManaged) return;
    setErrorMsg(null);
    setStatusMsg(null);

    if (!Number.isFinite(rawQty) || rawQty < 0) {
      setErrorMsg('Stock count must be 0 or higher.');
      return;
    }

    const nextQty = Math.max(0, Math.round(rawQty * 100) / 100);
    const nowIso = new Date().toISOString();

    if (isSignedInMode && supabase && user) {
      try {
        const { error } = await withTimeout(
          supabase
            .from('medicine_inventory')
            .update({ quantity_on_hand: nextQty, updated_at: nowIso })
            .eq('id', item.id)
            .eq('patient_user_id', user.id),
          12000,
        );
        if (error) {
          if (isSessionExpiredError(error)) void handleSessionExpired();
          setErrorMsg(toPlainServiceError(error, 'database'));
          return;
        }
        setSignedInItems((prev) =>
          prev.map((row) =>
            row.id === item.id ? { ...row, quantityOnHand: nextQty, updatedAt: nowIso } : row,
          ),
        );
      } catch (err) {
        setErrorMsg(toPlainServiceError(err, 'database'));
        return;
      }
    } else {
      const updated = demoItems.map((row) =>
        row.id === item.id ? { ...row, quantityOnHand: nextQty, updatedAt: nowIso } : row,
      );
      setDemoItems(updated);
      saveDemoInventory(updated);
    }

    setEditingStockId(null);
    setEditingStockValue('');
    announce(`${item.medicineName} count updated to ${nextQty} ${item.unitLabel}.`);
    window.dispatchEvent(new CustomEvent(INVENTORY_UPDATED_EVENT));
  };

  const handleAdjustStock = async (item: InventoryItem, delta: number) => {
    await handleSetStock(item, item.quantityOnHand + delta);
  };

  const handleRemoveItem = async (itemId: string) => {
    if (activeProfile.isChildManaged) return;
    setErrorMsg(null);
    setStatusMsg(null);

    if (isSignedInMode && supabase && user) {
      try {
        const { error } = await withTimeout(
          supabase
            .from('medicine_inventory')
            .delete()
            .eq('id', itemId)
            .eq('patient_user_id', user.id),
          12000,
        );
        if (error) {
          if (isSessionExpiredError(error)) void handleSessionExpired();
          setErrorMsg(toPlainServiceError(error, 'database'));
          return;
        }
        setSignedInItems((prev) => prev.filter((row) => row.id !== itemId));
      } catch (err) {
        setErrorMsg(toPlainServiceError(err, 'database'));
        return;
      }
    } else {
      const updated = demoItems.filter((row) => row.id !== itemId);
      setDemoItems(updated);
      saveDemoInventory(updated);
    }

    setStatusMsg('Removed item from inventory.');
    announce('Removed medicine from inventory.');
    window.dispatchEvent(new CustomEvent(INVENTORY_UPDATED_EVENT));
  };

  const handleShareLowStockAlert = async (item: InventoryItem) => {
    if (!isSignedInMode || !supabase || !user) return;
    setErrorMsg(null);
    setStatusMsg(null);

    try {
      const { error } = await withTimeout(
        supabase.from('family_alerts').insert({
          patient_user_id: user.id,
          alert_type: 'low_stock',
          title: `Refill needed: ${item.medicineName}`,
          detail: `${item.quantityOnHand} ${item.unitLabel} remaining (threshold: ${item.refillThreshold} ${item.unitLabel}).`,
          is_resolved: false,
        }),
        12000,
      );
      if (error) {
        if (isSessionExpiredError(error)) void handleSessionExpired();
        setErrorMsg(toPlainServiceError(error, 'database'));
        return;
      }
      setStatusMsg(
        `Added low-stock alert for ${item.medicineName}. Family members with Alerts sharing enabled can see it.`,
      );
    } catch (err) {
      setErrorMsg(toPlainServiceError(err, 'database'));
    }
  };

  return (
    <div className="space-y-8">
      <PageHeaderBand>
        <div className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="type-display text-ink">Refills and stock</h1>
              <p className="mt-1.5 max-w-[54ch] type-body text-muted">
                Track remaining stock and refill levels.
              </p>
            </div>

            {isSignedInMode && (
              <button
                type="button"
                onClick={() => void loadSignedInInventory()}
                disabled={loading}
                className="inline-flex min-h-[48px] items-center gap-2 rounded-[12px] bg-subtle px-4 type-caption font-bold text-ink hover:bg-card"
              >
                <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>Refresh</span>
              </button>
            )}
          </div>

          <PersonChooser />
        </div>
      </PageHeaderBand>

      {/* Refill alert summary */}
      <section aria-labelledby="refill-alerts-heading" className="space-y-3">
        <h2 id="refill-alerts-heading" className="type-heading text-ink">
          Refill status ({refillNeededItems.length} at or below threshold)
        </h2>

        {refillNeededItems.length === 0 ? (
          <div className="flex items-start gap-2.5 rounded-[24px] border border-safe-fg/30 bg-safe-bg p-5 text-safe-fg">
            <Check className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <p className="type-body font-bold">
              All tracked medicines are above your refill threshold.
            </p>
          </div>
        ) : (
          <ul className="space-y-2.5">
            {refillNeededItems.map((item) => {
              const status = getStockStatus(item);
              const isOut = status === 'out';
              return (
                <li
                  key={item.id}
                  role="status"
                  className={`flex flex-wrap items-center justify-between gap-3 rounded-[24px] border p-4 ${
                    isOut
                      ? 'border-danger-fg/35 bg-danger-bg text-danger-fg'
                      : 'border-caution-fg/35 bg-caution-bg text-caution-fg'
                  }`}
                >
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                    <div>
                      <p className="type-body font-bold">
                        {item.medicineName} — {isOut ? 'Out of stock' : 'Refill threshold reached'}
                      </p>
                      <p className="type-caption text-ink">
                        {item.quantityOnHand} {item.unitLabel} left (refill alert at{' '}
                        {item.refillThreshold} {item.unitLabel})
                      </p>
                    </div>
                  </div>

                  {isSignedInMode && (
                    <button
                      type="button"
                      onClick={() => void handleShareLowStockAlert(item)}
                      className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink hover:bg-canvas"
                    >
                      <Bell className="h-4 w-4 text-primary" aria-hidden="true" />
                      <span>Post family alert</span>
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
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

      {/* Add inventory item (blocked on child profile) */}
      {activeProfile.isChildManaged ? (
        <section className="rounded-[28px] border border-caution-fg/30 bg-caution-bg p-6">
          <h2 className="type-heading text-caution-fg">Parent only</h2>
          <p className="mt-1.5 max-w-[60ch] type-body text-ink">
            A child cannot edit medicine inventory or refill settings. Switch to a parent profile
            to update stock counts.
          </p>
        </section>
      ) : (
        <section
          aria-labelledby="add-inventory-heading"
          className="rounded-[28px] border border-border-subtle bg-card p-6 sm:p-8 space-y-5"
        >
          <div>
            <h2 id="add-inventory-heading" className="type-heading text-ink">
              Add a medicine to inventory
            </h2>
            {activeProfile.medicines.length > 0 && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <span className="type-caption font-bold text-muted">Quick fill:</span>
                {activeProfile.medicines.map((med) => (
                  <button
                    key={med.id}
                    type="button"
                    onClick={() => setMedicineName(med.name)}
                    className="min-h-[44px] rounded-full border border-border-subtle bg-canvas px-3.5 type-caption font-bold text-ink hover:bg-subtle"
                  >
                    {med.name}
                  </button>
                ))}
              </div>
            )}
          </div>

          <form onSubmit={handleAddItem} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div className="sm:col-span-2 lg:col-span-1">
                <label htmlFor="inv-med-name" className="block type-caption font-bold text-ink">
                  Medicine name
                </label>
                <input
                  id="inv-med-name"
                  type="text"
                  required
                  value={medicineName}
                  onChange={(e) => setMedicineName(e.target.value)}
                  placeholder="Amlodipine 5 mg"
                  className="mt-1.5 min-h-[52px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
                />
              </div>

              <div>
                <label htmlFor="inv-unit" className="block type-caption font-bold text-ink">
                  Unit
                </label>
                <select
                  id="inv-unit"
                  value={unitLabel}
                  onChange={(e) => setUnitLabel(e.target.value)}
                  className="mt-1.5 min-h-[52px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
                >
                  {UNIT_OPTIONS.map((unit) => (
                    <option key={unit} value={unit}>
                      {unit}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="inv-qty" className="block type-caption font-bold text-ink">
                  Quantity on hand
                </label>
                <input
                  id="inv-qty"
                  type="number"
                  min={0}
                  step="0.5"
                  required
                  value={quantityOnHand}
                  onChange={(e) => setQuantityOnHand(e.target.value)}
                  className="mt-1.5 min-h-[52px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
                />
              </div>

              <div>
                <label htmlFor="inv-threshold" className="block type-caption font-bold text-ink">
                  Refill alert at or below
                </label>
                <input
                  id="inv-threshold"
                  type="number"
                  min={0}
                  step="0.5"
                  required
                  value={refillThreshold}
                  onChange={(e) => setRefillThreshold(e.target.value)}
                  className="mt-1.5 min-h-[52px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
                />
              </div>

              <div>
                <label htmlFor="inv-daily" className="block type-caption font-bold text-ink">
                  Used per day (0 if as needed)
                </label>
                <input
                  id="inv-daily"
                  type="number"
                  min={0}
                  step="0.5"
                  required
                  value={dailyUsage}
                  onChange={(e) => setDailyUsage(e.target.value)}
                  className="mt-1.5 min-h-[52px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
                />
              </div>

              <div>
                <label htmlFor="inv-notes" className="block type-caption font-bold text-ink">
                  Notes (optional)
                </label>
                <input
                  id="inv-notes"
                  type="text"
                  maxLength={300}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Needs prescription at pharmacy"
                  className="mt-1.5 min-h-[52px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={saving}
              className="inline-flex min-h-[56px] items-center gap-2 rounded-full bg-primary px-6 type-body font-bold text-on-primary hover:bg-primary-hover disabled:opacity-50"
            >
              <Plus className="h-5 w-5" aria-hidden="true" />
              <span>{saving ? 'Saving...' : 'Save to inventory'}</span>
            </button>
          </form>
        </section>
      )}

      {/* Tracked inventory list */}
      <section aria-labelledby="inventory-list-heading" className="space-y-4">
        <h2 id="inventory-list-heading" className="type-heading text-ink">
          Tracked stock ({activeItems.length})
        </h2>

        {activeItems.length === 0 ? (
          <div className="rounded-[24px] border border-border-subtle bg-card p-6">
            <p className="type-body text-muted">
              No medicines tracked in inventory yet.
            </p>
          </div>
        ) : (
          <ul className="space-y-3">
            {activeItems.map((item) => {
              const status = getStockStatus(item);
              const daysLeft = estimateDaysRemaining(item.quantityOnHand, item.dailyUsage);
              return (
                <li
                  key={item.id}
                  className="rounded-[24px] border border-border-subtle bg-card p-5 space-y-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <Package className="h-5 w-5 text-primary shrink-0" aria-hidden="true" />
                        <h3 className="type-heading text-ink">{item.medicineName}</h3>
                        {status === 'out' ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-danger-bg px-3 py-1 type-caption font-bold text-danger-fg">
                            <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Out of stock</span>
                          </span>
                        ) : status === 'refill' ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-caution-bg px-3 py-1 type-caption font-bold text-caution-fg">
                            <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Refill needed</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full bg-safe-bg px-3 py-1 type-caption font-bold text-safe-fg">
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Above threshold</span>
                          </span>
                        )}
                      </div>

                      <p className="type-body font-bold text-ink">
                        {item.quantityOnHand} {item.unitLabel} on hand · Refill alert at{' '}
                        {item.refillThreshold} {item.unitLabel}
                      </p>
                      <p className="type-caption text-muted">
                        {daysLeft !== null
                          ? `Estimated ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'} left at ${item.dailyUsage} ${item.unitLabel}/day`
                          : 'As-needed medicine (no daily usage rate set)'}
                      </p>
                      {item.notes && <p className="type-caption text-muted">Note: {item.notes}</p>}
                    </div>

                    {!activeProfile.isChildManaged && (
                      <div className="flex flex-wrap items-center gap-2">
                        {editingStockId === item.id ? (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              void handleSetStock(item, Number(editingStockValue));
                            }}
                            className="flex flex-wrap items-center gap-2"
                          >
                            <label htmlFor={`correct-stock-${item.id}`} className="sr-only">
                              Correct stock for {item.medicineName}
                            </label>
                            <input
                              id={`correct-stock-${item.id}`}
                              type="number"
                              min={0}
                              step="0.5"
                              required
                              value={editingStockValue}
                              onChange={(e) => setEditingStockValue(e.target.value)}
                              className="min-h-[44px] w-24 rounded-[12px] border border-border-subtle bg-canvas px-3 type-caption font-bold text-ink"
                            />
                            <button
                              type="submit"
                              className="inline-flex min-h-[44px] items-center rounded-full bg-primary px-3.5 type-caption font-bold text-on-primary hover:bg-primary-hover"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingStockId(null);
                                setEditingStockValue('');
                              }}
                              className="inline-flex min-h-[44px] items-center rounded-full border border-border-subtle bg-canvas px-3.5 type-caption font-bold text-muted hover:bg-subtle"
                            >
                              Cancel
                            </button>
                          </form>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingStockId(item.id);
                              setEditingStockValue(String(item.quantityOnHand));
                            }}
                            className="inline-flex min-h-[48px] items-center gap-1 rounded-full border border-border-subtle bg-canvas px-4 type-caption font-bold text-ink hover:bg-subtle"
                          >
                            <Pencil className="h-4 w-4" aria-hidden="true" />
                            <span>Correct stock</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleAdjustStock(item, 10)}
                          className="inline-flex min-h-[48px] items-center gap-1 rounded-full border border-border-subtle bg-canvas px-4 type-caption font-bold text-ink hover:bg-subtle"
                        >
                          <Plus className="h-4 w-4" aria-hidden="true" />
                          <span>Add 10</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRemoveItem(item.id)}
                          className="inline-flex min-h-[48px] items-center gap-1 rounded-full border border-border-subtle bg-canvas px-4 type-caption font-bold text-muted hover:bg-subtle hover:text-ink"
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                          <span>Remove</span>
                        </button>
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Plain outbound pharmacy links — NO partnership claims */}
      <section
        aria-labelledby="pharmacy-links-heading"
        className="rounded-[28px] border border-border-subtle bg-subtle p-6 sm:p-8 space-y-4"
      >
        <div>
          <h2 id="pharmacy-links-heading" className="type-heading text-ink">
            Where to refill (plain outbound pharmacy links)
          </h2>
          <p className="mt-1.5 max-w-[64ch] type-caption text-ink">
            <strong>No partnerships or endorsements.</strong> Paracetamol has no partnership,
            sponsorship, or commission arrangement with any pharmacy listed below. These are plain
            external links for convenience; you can also refill at your local neighbourhood chemist
            and always confirm generic equivalents with your pharmacist.
          </p>
        </div>

        <ul className="grid gap-3 sm:grid-cols-2">
          {EXTERNAL_PHARMACY_LINKS.map((pharm) => (
            <li key={pharm.id}>
              <a
                href={pharm.url}
                target="_blank"
                rel="noopener noreferrer"
                className="flex min-h-[76px] items-center justify-between gap-3 rounded-[20px] border border-border-subtle bg-card p-4 text-left no-underline hover:bg-canvas"
              >
                <span className="space-y-0.5">
                  <span className="block type-body font-bold text-ink">{pharm.name}</span>
                  <span className="block type-caption text-muted">{pharm.description}</span>
                </span>
                <ExternalLink className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
              </a>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
