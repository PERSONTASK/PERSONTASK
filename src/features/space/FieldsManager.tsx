import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Plus, Trash2, X, GripVertical } from 'lucide-react';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { CustomFieldDef, FieldType } from '@/types';

const TYPES: FieldType[] = ['text', 'number', 'datetime', 'checkbox', 'select'];

/**
 * Uma linha de campo, arrastável pela alcinha.
 *
 * O arrastar só começa pela alcinha de propósito: este painel rola, e um
 * arrastar que pega o cartão inteiro briga com a rolagem — some no toque
 * e atrapalha no mouse.
 */
function SortableRow({ id, children }: { id: string; children: ReactNode }) {
  const { setNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({ id });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        'rounded-lg border border-line/10 bg-surface-raised p-3',
        isDragging && 'opacity-50 shadow-lift',
      )}
    >
      <div className="flex items-start gap-2">
        <button
          {...attributes}
          {...listeners}
          className="mt-0.5 shrink-0 cursor-grab text-ink-faint transition hover:text-ink active:cursor-grabbing"
          aria-label="Reordenar"
        >
          <GripVertical size={15} />
        </button>
        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </div>
  );
}

export function FieldsManager({
  spaceId,
  fieldDefs,
  onChanged,
}: {
  spaceId: string;
  fieldDefs: CustomFieldDef[];
  onChanged: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [type, setType] = useState<FieldType>('text');

  /**
   * Ordem mostrada na tela. Ela anda na hora que você solta o campo e só
   * depois a gravação acontece — antes cada mudança esperava o banco e o
   * recarregamento do Espaço, o que deixava a reordenação travada.
   */
  const [order, setOrder] = useState<CustomFieldDef[]>(fieldDefs);
  useEffect(() => setOrder(fieldDefs), [fieldDefs]);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  async function onDragEnd(e: DragEndEvent) {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const from = order.findIndex((d) => d.id === active.id);
    const to = order.findIndex((d) => d.id === over.id);
    if (from < 0 || to < 0) return;
    const next = arrayMove(order, from, to);
    setOrder(next); // move já, grava depois
    await api.fields.reorderDefs(next.map((d) => d.id));
    await onChanged();
  }

  async function add() {
    if (!name.trim()) return;
    await api.fields.createDef({
      space_id: spaceId,
      name: name.trim(),
      type,
      config: type === 'select' ? { options: [] } : {},
      show_on_face_default: false,
      position: fieldDefs.length,
    });
    setName('');
    setType('text');
    await onChanged();
  }

  async function remove(def: CustomFieldDef) {
    if (!confirm(`${t('common.delete')} "${def.name}"?`)) return;
    await api.fields.removeDef(def.id);
    await onChanged();
  }

  async function addOption(def: CustomFieldDef, option: string) {
    if (!option.trim()) return;
    const options = [...(def.config.options ?? []), option.trim()];
    await api.fields.updateDef(def.id, { config: { ...def.config, options } });
    await onChanged();
  }

  async function removeOption(def: CustomFieldDef, idx: number) {
    const options = (def.config.options ?? []).filter((_, i) => i !== idx);
    await api.fields.updateDef(def.id, { config: { ...def.config, options } });
    await onChanged();
  }

  /** Vale para todos os cards, inclusive os que já existem. */
  async function toggleFace(def: CustomFieldDef) {
    await api.fields.setFaceVisibility(def.id, !def.show_on_face_default);
    await onChanged();
  }

  /** Move o campo na ordem em que ele aparece dentro do card. */
  /** Campo numérico passa a ser exibido como dinheiro, na moeda do Espaço. */
  async function toggleMoney(def: CustomFieldDef) {
    await api.fields.updateDef(def.id, { config: { ...def.config, money: !def.config.money } });
    await onChanged();
  }

  return (
    <div className="space-y-3">
      {fieldDefs.length > 1 && (
        <p className="text-[11px] leading-snug text-ink-faint">
          {t('fields.dragHint')} {t('fields.faceHint')}
        </p>
      )}
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
      <SortableContext items={order.map((d) => d.id)} strategy={verticalListSortingStrategy}>
      {order.map((def) => (
        <SortableRow key={def.id} id={def.id}>
          <div className="flex items-center gap-2">
            <span className="flex-1 text-sm font-semibold">{def.name}</span>
            <span className="rounded-full bg-brand-indigo/10 px-2 py-0.5 text-[10px] font-bold text-brand-indigo">
              {t(`fields.${def.type}`)}
            </span>
            {def.type === 'number' && (
              <label className="flex items-center gap-1 text-[11px] text-ink-soft" title={t('fields.moneyHint')}>
                <input
                  type="checkbox"
                  className="accent-brand-indigo"
                  checked={!!def.config.money}
                  onChange={() => toggleMoney(def)}
                />
                {t('fields.money')}
              </label>
            )}
            <label className="flex items-center gap-1 text-[11px] text-ink-soft">
              <input
                type="checkbox"
                className="accent-brand-indigo"
                checked={def.show_on_face_default}
                onChange={() => toggleFace(def)}
              />
              {t('item.showOnFace')}
            </label>
            <button className="text-ink-faint hover:text-red-500" onClick={() => remove(def)}>
              <Trash2 size={14} />
            </button>
          </div>

          {def.type === 'select' && (
            <div className="mt-2">
              <div className="flex flex-wrap gap-1">
                {(def.config.options ?? []).map((o, i) => (
                  <span
                    key={i}
                    className="flex items-center gap-1 rounded-full bg-line/10 px-2 py-0.5 text-xs"
                  >
                    {o}
                    <button onClick={() => removeOption(def, i)} className="text-ink-faint hover:text-red-500">
                      <X size={11} />
                    </button>
                  </span>
                ))}
              </div>
              <input
                className="field mt-1.5 py-1 text-xs"
                placeholder={t('fields.addOption')}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    addOption(def, e.currentTarget.value);
                    e.currentTarget.value = '';
                  }
                }}
              />
            </div>
          )}
        </SortableRow>
      ))}
      </SortableContext>
      </DndContext>

      <div className="flex items-end gap-2 rounded-lg border border-dashed border-line/15 p-3">
        <div className="flex-1">
          <label className="label">{t('fields.fieldName')}</label>
          <input className="field mt-1 py-1.5" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <label className="label">{t('fields.fieldType')}</label>
          <select className="field mt-1 py-1.5" value={type} onChange={(e) => setType(e.target.value as FieldType)}>
            {TYPES.map((ty) => (
              <option key={ty} value={ty}>
                {t(`fields.${ty}`)}
              </option>
            ))}
          </select>
        </div>
        <button className="btn-primary" onClick={add} disabled={!name.trim()}>
          <Plus size={15} />
        </button>
      </div>
    </div>
  );
}
