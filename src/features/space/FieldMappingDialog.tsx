import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowRight, Save, Wand2 } from 'lucide-react';
import { api, suggestFieldMap } from '@/lib/api';
import { Modal } from '@/components/Modal';
import { Spinner } from '@/components/Spinner';
import type { CustomFieldDef } from '@/types';

/**
 * De/para dos campos personalizados entre dois Espaços.
 *
 * Aparece na **primeira migração** de card entre eles, já preenchida com
 * a sugestão automática (nome + tipo iguais), e fica guardada. Dá para
 * rever depois pelo próprio diálogo de migração.
 *
 * Só oferecemos destinos do **mesmo tipo**: mandar uma data para um campo
 * de texto gravaria um valor que o campo não sabe exibir.
 */
export function FieldMappingDialog({
  sourceSpaceId,
  targetSpaceId,
  targetSpaceName,
  userId,
  onClose,
  onSaved,
}: {
  sourceSpaceId: string;
  targetSpaceId: string;
  targetSpaceName: string;
  userId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const [source, setSource] = useState<CustomFieldDef[]>([]);
  const [target, setTarget] = useState<CustomFieldDef[]>([]);
  const [map, setMap] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    Promise.all([
      api.fields.listDefs(sourceSpaceId),
      api.fields.listDefs(targetSpaceId),
      api.fields.mapping(sourceSpaceId, targetSpaceId),
    ])
      .then(([src, dst, saved]) => {
        if (!alive) return;
        setSource(src);
        setTarget(dst);
        // Já combinado antes vence; na primeira vez, a sugestão.
        setMap(saved?.map ?? suggestFieldMap(src, dst));
      })
      .catch((e) => {
        console.error('[de/para] falha ao carregar', e);
        setError(t('mapping.loadFailed'));
      })
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceSpaceId, targetSpaceId]);

  const linked = useMemo(() => Object.values(map).filter(Boolean).length, [map]);

  async function save() {
    setSaving(true);
    setError('');
    try {
      await api.fields.saveMapping({ sourceSpaceId, targetSpaceId, map, userId });
      onSaved();
    } catch (e) {
      console.error('[de/para] falha ao salvar', e);
      setError(t('mapping.saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      width={620}
      title={`${t('mapping.title')} → ${targetSpaceName}`}
      footer={
        <>
          <button className="btn-secondary" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn-primary" onClick={save} disabled={saving || loading}>
            {saving ? <Spinner /> : <Save size={15} />} {t('common.save')}
          </button>
        </>
      }
    >
      {loading ? (
        <div className="flex justify-center py-12 text-brand-indigo">
          <Spinner className="h-7 w-7" />
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-ink-soft">{t('mapping.intro')}</p>

          {source.length === 0 ? (
            <p className="rounded-lg border border-line/15 p-4 text-center text-sm text-ink-faint">
              {t('mapping.noSourceFields')}
            </p>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wide text-ink-faint">
                  {t('mapping.linkedCount', { count: linked, total: source.length })}
                </span>
                <button
                  className="btn-secondary px-2.5 py-1 text-xs"
                  onClick={() => setMap(suggestFieldMap(source, target))}
                >
                  <Wand2 size={13} /> {t('mapping.suggest')}
                </button>
              </div>

              <div className="space-y-1.5">
                {source.map((from) => {
                  const options = target.filter((to) => to.type === from.type);
                  return (
                    <div key={from.id} className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-sm" title={from.name}>
                        {from.name}
                        <span className="ml-1.5 text-[10px] font-bold uppercase text-ink-faint">
                          {t(`fields.${from.type}`)}
                        </span>
                      </span>
                      <ArrowRight size={14} className="shrink-0 text-ink-faint" />
                      {options.length === 0 ? (
                        /* Sem destino do mesmo tipo não há o que escolher — dizer
                           isso é mais honesto do que oferecer uma lista vazia. */
                        <span className="w-[46%] shrink-0 truncate rounded-lg border border-dashed border-line/25 px-2 py-1 text-xs text-ink-faint">
                          {t('mapping.noTarget')}
                        </span>
                      ) : (
                        <select
                          className="field w-[46%] py-1 text-sm"
                          value={map[from.id] ?? ''}
                          onChange={(e) =>
                            setMap((prev) => {
                              const next = { ...prev };
                              if (e.target.value) next[from.id] = e.target.value;
                              else delete next[from.id];
                              return next;
                            })
                          }
                        >
                          <option value="">{t('mapping.skip')}</option>
                          {options.map((to) => (
                            <option key={to.id} value={to.id}>
                              {to.name}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="flex gap-2 rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-xs text-amber-600 dark:text-amber-400">
                <span>ℹ️</span>
                <span>{t('mapping.note')}</span>
              </div>
            </>
          )}

          {error && <p className="text-sm text-red-500">{error}</p>}
        </div>
      )}
    </Modal>
  );
}
