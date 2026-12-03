import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { ModelConfiguration, ModelParameters, ModelProvider } from '@dlow-pet/contracts';
import { command } from '../host';
import { editModelParameters } from '../../../../packages/contracts/src/model-rules';

export interface ModelResolution {
  model: ModelConfiguration;
  matched: boolean;
  revision: number;
}
export function resolveDraft(
  provider: ModelProvider,
  draft: ModelConfiguration,
): Promise<ModelResolution> {
  return command('resolve_model_config', {
    modelId: draft.id.trim(),
    api: provider.api,
    baseUrl: provider.baseUrl,
    templateId: provider.templateId,
  });
}

export function useSmartModel(
  editor: ModelConfiguration | undefined,
  setEditor: Dispatch<SetStateAction<ModelConfiguration | undefined>>,
  provider: ModelProvider,
) {
  const [status, setStatus] = useState<'idle' | 'resolving' | 'matched' | 'fallback' | 'error'>(
    'idle',
  );
  const generation = useRef(0);
  const mode = editor?.configurationMode;
  useEffect(() => {
    const current = ++generation.current;
    if (mode !== 'smart' || !editor?.id.trim() || !provider.baseUrl) {
      setStatus('idle');
      return;
    }
    setStatus('resolving');
    const timer = setTimeout(() => {
      void resolveDraft(provider, editor)
        .then((result) => {
          if (generation.current !== current) return;
          setEditor((latest) =>
            latest && latest.configurationMode === 'smart'
              ? { ...latest, ...result.model, ...latest.overrides, overrides: latest.overrides }
              : latest,
          );
          setStatus(result.matched ? 'matched' : 'fallback');
        })
        .catch(() => {
          if (generation.current === current) setStatus('error');
        });
    }, 1200);
    return () => {
      generation.current++;
      clearTimeout(timer);
    };
  }, [editor?.id, mode, provider.id, provider.api, provider.baseUrl, provider.templateId]);
  const edit = (changes: Partial<ModelParameters>) =>
    setEditor((current) =>
      current
        ? {
            ...editModelParameters(current, changes),
            overrides: { ...current.overrides, ...changes },
          }
        : current,
    );
  const restore = () => {
    generation.current++;
    setEditor((current) =>
      current ? { ...current, configurationMode: 'smart', overrides: {} } : current,
    );
    // An explicit reset also resolves an unchanged model identity.
    if (!editor?.id.trim()) return;
    const current = ++generation.current;
    setStatus('resolving');
    void resolveDraft(provider, editor)
      .then((result) => {
        if (generation.current !== current) return;
        setEditor((latest) =>
          latest
            ? { ...latest, ...result.model, ...latest.overrides, overrides: latest.overrides }
            : latest,
        );
        setStatus(result.matched ? 'matched' : 'fallback');
      })
      .catch(() => {
        if (generation.current === current) setStatus('error');
      });
  };
  const toggle = (enabled: boolean) =>
    setEditor((current) =>
      current ? { ...current, configurationMode: enabled ? 'smart' : 'manual' } : current,
    );
  return { status, edit, restore, toggle };
}
