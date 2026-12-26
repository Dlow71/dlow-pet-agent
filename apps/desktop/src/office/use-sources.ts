import { useEffect, useMemo, useRef, useState } from 'react';
import type { HostSnapshot } from '@dlow-pet/contracts';
import {
  type OfficeSource,
  type ResearchSource,
  sourceLimit,
} from '../../../../packages/contracts/src/office';
import { command } from '../host';
import { sourceList, sourceSelection, type SourceItem } from './source-list';

type Options = {
  state: HostSnapshot;
  source: OfficeSource;
  sessionId: string;
  workspaceId?: string;
  report: (error: unknown) => void;
  reset: () => void;
};

export function useSources({ state, source, sessionId, workspaceId, report, reset }: Options) {
  const [pins, setPins] = useState<ResearchSource[]>([]);
  const [folder, setFolder] = useState<ResearchSource[]>([]);
  const [limited, setLimited] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState('');
  const [marked, setMarked] = useState<string[]>();
  const [refresh, setRefresh] = useState(0);
  const pending = useRef(false);
  const scope = { sessionId, workspaceId };
  const assets = useMemo(
    () =>
      state.assets
        .filter((a) => a.sessionId === sessionId)
        .map((a) => ({ name: a.name, source: { assetId: a.id } })),
    [state.assets, sessionId],
  );
  const files = useMemo(
    () => sourceList(source, pins, assets, folder),
    [source, pins, assets, folder],
  );
  const selected = useMemo(() => sourceSelection(files, marked), [files, marked]);

  useEffect(() => {
    let live = true;
    setLoading(true);
    // Opening the list only asks for metadata. No pinned file is read until
    // a user runs a search, even when the name previously matched a topic.
    const lists = command<ResearchSource[]>('office_action', { ...scope, action: 'source_pins' })
      .then((data) => {
        if (live) setPins(data);
      })
      .catch((error) => {
        if (live) report(error);
      });
    const index = workspaceId
      ? command<{ files: string[]; truncated?: boolean }>('workspace_action', {
          sessionId,
          action: 'workspace_index',
          args: {},
        })
          .then((data) => {
            if (!live) return;
            setFolder(data.files.map((path) => ({ name: path, source: { workspaceId, path } })));
            setLimited(!!data.truncated);
          })
          .catch((error) => {
            if (live) report(error);
          })
      : undefined;
    void Promise.all([lists, index]).then(() => {
      if (live) setLoading(false);
    });
    return () => {
      live = false;
    };
  }, [sessionId, workspaceId, refresh]);

  function select(ids: string[]) {
    reset();
    setMarked(ids.slice(0, sourceLimit));
  }

  async function pin(item: SourceItem) {
    if (loading || pending.current) return;
    pending.current = true;
    setSaving(item.id);
    try {
      const result = await command<ResearchSource[]>('office_action', {
        ...scope,
        action: 'pin_source',
        source: item.source,
        pinned: !item.pinned,
      });
      // Keep explicit selections when reordering the list. Unpinning a
      // missing source also removes its stale search hits.
      const next = sourceList(source, result, assets, folder);
      const selection = sourceSelection(next, selected);
      if (!item.pinned && !selection.includes(item.id) && selection.length < sourceLimit)
        selection.push(item.id);
      if (selection.length !== selected.length) reset();
      setMarked(selection);
      setPins(result);
    } catch (error) {
      report(error);
    } finally {
      setSaving('');
      pending.current = false;
    }
  }
  function rescan() {
    if (loading || pending.current) return;
    reset();
    setMarked(selected);
    setRefresh((value) => value + 1);
  }
  return { files, selected, select, pin, saving, limited, loading, rescan };
}
