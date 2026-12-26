import { useEffect, useMemo, useRef, useState } from 'react';
import type { HostSnapshot } from '@dlow-pet/contracts';
import {
  type OfficeSource,
  type SourceCatalog,
  referenceFile,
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

// The library and the feedback picker use the same metadata-only catalog.
// Refreshing chat attachments should never trigger a new project tree walk.
export function useSourceCatalog(
  { state, source, sessionId, workspaceId, report }: Omit<Options, 'reset'>,
  enabled = true,
) {
  const [pins, setPins] = useState<ResearchSource[]>([]);
  const [assets, setAssets] = useState<ResearchSource[]>([]);
  const [folder, setFolder] = useState<ResearchSource[]>([]);
  const [limited, setLimited] = useState(false);
  const [attachmentsLimited, setAttachmentsLimited] = useState(false);
  const [listing, setListing] = useState(true);
  const [scanning, setScanning] = useState(!!workspaceId);
  const [refresh, setRefresh] = useState(0);
  const newest = enabled
    ? state.assets.find((a) => a.sessionId === sessionId && referenceFile.test(a.name))?.id
    : undefined;
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    setListing(true);
    command<SourceCatalog>('office_action', { sessionId, workspaceId, action: 'source_files' })
      .then((data) => {
        if (!live) return;
        setPins(data.pins);
        setAssets(data.assets);
        setAttachmentsLimited(data.truncated);
      })
      .catch((e) => {
        if (live) report(e);
      })
      .finally(() => {
        if (live) setListing(false);
      });
    return () => {
      live = false;
    };
  }, [enabled, sessionId, workspaceId, refresh, newest]);
  useEffect(() => {
    if (!enabled || !workspaceId) return;
    let live = true;
    setScanning(true);
    command<{ files: string[]; truncated?: boolean }>('workspace_action', {
      sessionId,
      action: 'workspace_index',
      args: {},
    })
      .then((data) => {
        if (!live) return;
        setFolder(data.files.map((path) => ({ name: path, source: { workspaceId, path } })));
        setLimited(!!data.truncated);
      })
      .catch((e) => {
        if (live) report(e);
      })
      .finally(() => {
        if (live) setScanning(false);
      });
    return () => {
      live = false;
    };
  }, [enabled, sessionId, workspaceId, refresh]);
  useEffect(() => {
    setPins([]);
    setAssets([]);
    setFolder([]);
    setLimited(false);
    setAttachmentsLimited(false);
    setListing(true);
    setScanning(!!workspaceId);
  }, [enabled, sessionId, workspaceId]);
  const files = useMemo(
    () => sourceList(source, pins, assets, folder),
    [source, pins, assets, folder],
  );
  return {
    files,
    assets,
    folder,
    setPins,
    limited,
    attachmentsLimited,
    loading: listing || scanning,
    setRefresh,
  };
}

export function useSources(options: Options) {
  const { source, sessionId, workspaceId, report, reset } = options;
  const { files, assets, folder, setPins, limited, attachmentsLimited, loading, setRefresh } =
    useSourceCatalog(options);
  const [saving, setSaving] = useState('');
  const [marked, setMarked] = useState<string[]>();
  const pending = useRef(false);
  const scope = { sessionId, workspaceId };
  const selected = useMemo(() => sourceSelection(files, marked), [files, marked]);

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
  return { files, selected, select, pin, saving, limited, attachmentsLimited, loading, rescan };
}
