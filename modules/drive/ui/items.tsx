'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon, Spinner, cx, fmt } from '@labelconsole/ui';
import { Button, Modal, api, useToast } from '@labelconsole/ui/client';

export type BrowserFolder = { id: string; name: string; mirror: boolean; locked: boolean };
export type BrowserFile = { id: string; name: string; size: number; createdAt: string; confidential: boolean; icon: string; thumb: string | null; locked: boolean; quarantined: boolean };
export type MoveTarget = { value: string; label: string; ancestors: string[] };

type Key = string; // `d:<folder id>` or `f:<file id>`
type Item = { key: Key; kind: 'folder'; folder: BrowserFolder } | { key: Key; kind: 'file'; file: BrowserFile };
type MenuState = { x: number; y: number; on: 'items' | 'background' };
type Dialog = { kind: 'rename'; item: Item } | { kind: 'new-folder' } | { kind: 'move'; keys: Key[] } | { kind: 'delete'; keys: Key[] };
type MenuEntry = { label: string; icon: string; run: () => void; danger?: boolean; hint?: string } | 'sep';

const DRAG_TYPE = 'application/x-labelconsole-drive';
const count = (n: number, what = 'item') => `${n} ${what}${n === 1 ? '' : 's'}`;
const idOf = (k: Key) => k.slice(2);
const nameOf = (it: Item) => (it.kind === 'folder' ? it.folder.name : it.file.name);
const lockedOf = (it: Item) => (it.kind === 'folder' ? it.folder.locked : it.file.locked);

/**
 * The Drive folder listing, worked like Google Drive: click, Ctrl/⌘-click and
 * Shift-click to select, drag a box over empty space to select many, a
 * right-click (or ⋮) menu for rename, move, copy, download, delete, drag items
 * onto a folder or the path above to move them, and drop files from the
 * desktop onto a folder to upload there.
 */
export function DriveBrowser({
  folderId,
  view,
  query,
  crumbs,
  folders,
  files,
  targets,
  can,
  toolbarEnd,
  summary,
  banner,
  upload,
  empty,
}: {
  folderId: string | null;
  view: 'grid' | 'list';
  /** The listing's own search params (folder, view, q), kept when a file is opened. */
  query: Record<string, string>;
  crumbs: Array<{ id: string; name: string }>;
  folders: BrowserFolder[];
  files: BrowserFile[];
  targets: MoveTarget[];
  can: { edit: boolean; create: boolean; delete: boolean; confidential: boolean; topLevel: boolean };
  toolbarEnd: ReactNode;
  summary: ReactNode;
  banner?: ReactNode;
  upload?: ReactNode;
  empty: ReactNode;
}) {
  const router = useRouter();
  const toast = useToast();
  const items = useMemo<Item[]>(() => [...folders.map((folder) => ({ key: `d:${folder.id}`, kind: 'folder' as const, folder })), ...files.map((file) => ({ key: `f:${file.id}`, kind: 'file' as const, file }))], [folders, files]);
  const byKey = useMemo(() => new Map(items.map((it) => [it.key, it])), [items]);

  const [picked, setPicked] = useState<Set<Key>>(() => new Set());
  // Whatever was refreshed away is no longer selected.
  const selected = useMemo(() => new Set([...picked].filter((k) => byKey.has(k))), [picked, byKey]);
  const anchor = useRef<Key | null>(null);
  const [focusKey, setFocusKey] = useState<Key | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [dropOn, setDropOn] = useState<string | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const els = useRef(new Map<Key, HTMLElement>());
  const dragKeys = useRef<Key[] | null>(null);
  const pointerType = useRef('mouse');
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setPicked(new Set());
    anchor.current = null;
    setFocusKey(null);
  }, [folderId, query.q]);

  const href = useCallback(
    (extra: Record<string, string>) => {
      const params = new URLSearchParams({ ...query, ...extra });
      if (params.get('view') === 'grid') params.delete('view');
      return `/drive${params.size ? `?${params}` : ''}`;
    },
    [query],
  );
  const folderHref = (id: string | null) => `/drive${id || view === 'list' ? `?${new URLSearchParams({ ...(id ? { folder: id } : {}), ...(view === 'list' ? { view } : {}) })}` : ''}`;
  const select = (keys: Iterable<Key>) => setPicked(new Set(keys));

  const open = (it: Item) => {
    if (it.kind === 'folder') router.push(folderHref(it.folder.id));
    else router.push(href({ file: it.file.id }), { scroll: false });
  };

  /* -------------------------------------------------------- actions -- */

  const bulk = async (body: Record<string, unknown>, done: (n: number) => string) => {
    setBusy(true);
    try {
      const res = await api<{ count: number }>('/drive/bulk', { body });
      toast(done(res.count));
      select([]);
      router.refresh();
      return true;
    } catch (e) {
      toast((e as Error).message, 'error');
      return false;
    } finally {
      setBusy(false);
    }
  };
  const split = (keys: Iterable<Key>) => {
    const list = [...keys].map((k) => byKey.get(k)).filter((it): it is Item => Boolean(it));
    return { list, folderIds: list.filter((it) => it.kind === 'folder').map((it) => idOf(it.key)), fileIds: list.filter((it) => it.kind === 'file').map((it) => idOf(it.key)) };
  };
  const targetName = (to: string | null) => (to ? (targets.find((t) => t.value === to)?.label.split(' / ').at(-1) ?? crumbs.find((c) => c.id === to)?.name ?? folders.find((f) => f.id === to)?.name ?? 'the folder') : 'Drive');
  const moveTo = (keys: Iterable<Key>, to: string | null) => {
    const { folderIds, fileIds } = split(keys);
    return bulk({ action: 'move', folderIds, fileIds, to }, (n) => `Moved ${count(n)} to ${targetName(to)}`);
  };
  const remove = (keys: Iterable<Key>) => {
    const { folderIds, fileIds } = split(keys);
    return bulk({ action: 'delete', folderIds, fileIds }, (n) => `Deleted ${count(n)}`);
  };
  const copy = (keys: Iterable<Key>) => bulk({ action: 'copy', fileIds: split(keys).fileIds }, (n) => (n === 1 ? 'Made a copy' : `Made ${n} copies`));
  const flagged = (keys: Iterable<Key>, value: boolean) => bulk({ action: 'confidential', fileIds: split(keys).fileIds, value }, (n) => (value ? `Marked ${count(n, 'file')} confidential` : `Removed the confidential flag from ${count(n, 'file')}`));

  const download = (keys: Iterable<Key>) => {
    const list = split(keys).list.filter((it): it is Extract<Item, { kind: 'file' }> => it.kind === 'file' && !it.file.quarantined);
    // One link per file, a beat apart: browsers ask once before allowing several downloads.
    list.forEach((it, i) =>
      setTimeout(() => {
        const a = document.createElement('a');
        a.href = `/api/v1/drive/files/${it.file.id}/content?download=1`;
        a.download = it.file.name;
        document.body.append(a);
        a.click();
        a.remove();
      }, i * 400),
    );
  };

  const copyLink = async (it: Item) => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${it.kind === 'folder' ? `/drive?folder=${it.folder.id}` : `/drive/files/${it.file.id}`}`);
      toast('Link copied');
    } catch {
      toast('Couldn’t copy the link', 'error');
    }
  };

  const uploadFiles = async (list: File[], to: string | null) => {
    if (list.length === 0) return;
    setUploading(list.length);
    let ok = 0;
    for (const file of list) {
      const form = new FormData();
      form.append('file', file);
      if (to) form.append('folderId', to);
      try {
        await api('/drive/files', { method: 'POST', form });
        ok++;
      } catch (e) {
        toast(`${file.name}: ${(e as Error).message}`, 'error');
      }
      setUploading((n) => n - 1);
    }
    if (ok) toast(`Uploaded ${count(ok, 'file')}${to !== folderId ? ` to ${targetName(to)}` : ''}`);
    router.refresh();
  };

  /* ------------------------------------------------------ selection -- */

  const clickItem = (e: MouseEvent, it: Item) => {
    e.stopPropagation();
    setFocusKey(it.key);
    // On a touch screen a tap opens, as a link would, unless something is already selected.
    if (pointerType.current === 'touch' && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      if (selected.size === 0) return open(it);
      const next = new Set(selected);
      if (next.has(it.key)) next.delete(it.key);
      else next.add(it.key);
      return select(next);
    }
    if (e.metaKey || e.ctrlKey) {
      const next = new Set(selected);
      if (next.has(it.key)) next.delete(it.key);
      else next.add(it.key);
      anchor.current = it.key;
      return select(next);
    }
    if (e.shiftKey && anchor.current && byKey.has(anchor.current)) return select(range(anchor.current, it.key));
    anchor.current = it.key;
    select([it.key]);
  };
  const range = (from: Key, to: Key) => {
    const a = items.findIndex((x) => x.key === from);
    const b = items.findIndex((x) => x.key === to);
    return items.slice(Math.min(a, b), Math.max(a, b) + 1).map((x) => x.key);
  };

  /** Drag a box over empty space to select everything it touches (Ctrl/⌘/Shift adds to the selection). */
  const startBox = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || e.pointerType === 'touch' || !area.current) return;
    if ((e.target as HTMLElement).closest('[data-drive-item], button, a, input, textarea, select')) return;
    e.preventDefault();
    area.current.focus({ preventScroll: true });
    setMenu(null);
    const startRect = area.current.getBoundingClientRect();
    const start = { x: e.clientX - startRect.left, y: e.clientY - startRect.top };
    const additive = e.ctrlKey || e.metaKey || e.shiftKey;
    const base = additive ? new Set(selected) : new Set<Key>();
    let last = { x: e.clientX, y: e.clientY };
    let moved = false;
    let frame = 0;

    const update = () => {
      if (!area.current) return;
      const r = area.current.getBoundingClientRect();
      const cur = { x: last.x - r.left, y: last.y - r.top };
      if (!moved && Math.hypot(cur.x - start.x, cur.y - start.y) < 5) return;
      moved = true;
      const x = Math.min(start.x, cur.x);
      const y = Math.min(start.y, cur.y);
      const w = Math.abs(cur.x - start.x);
      const h = Math.abs(cur.y - start.y);
      setBox({ x, y, w, h });
      const left = r.left + x;
      const top = r.top + y;
      const next = new Set(base);
      for (const [k, el] of els.current) {
        const b = el.getBoundingClientRect();
        if (b.right > left && b.left < left + w && b.bottom > top && b.top < top + h) {
          if (additive && base.has(k)) next.delete(k);
          else next.add(k);
        }
      }
      select(next);
    };
    // Near the top or bottom of the window, keep scrolling so the box can grow past it.
    const tick = () => {
      const edge = 48;
      const dy = last.y < edge ? -(edge - last.y) / 3 : last.y > window.innerHeight - edge ? (last.y - (window.innerHeight - edge)) / 3 : 0;
      if (dy && moved) {
        window.scrollBy(0, dy);
        update();
      }
      frame = requestAnimationFrame(tick);
    };
    const onMove = (ev: PointerEvent) => {
      last = { x: ev.clientX, y: ev.clientY };
      update();
    };
    const onScroll = () => moved && update();
    const finish = () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      window.removeEventListener('scroll', onScroll, true);
      setBox(null);
      if (!moved && !additive) select([]);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    window.addEventListener('scroll', onScroll, true);
    frame = requestAnimationFrame(tick);
  };

  /* ----------------------------------------------------------- menu -- */

  const openMenuFor = (it: Item, x: number, y: number) => {
    if (!selected.has(it.key)) {
      select([it.key]);
      anchor.current = it.key;
    }
    setFocusKey(it.key);
    setMenu({ x, y, on: 'items' });
  };
  const menuKeys = menu?.on === 'items' ? [...selected] : [];
  const entries = (): MenuEntry[] => {
    if (menu?.on === 'background') {
      return [
        ...(can.create ? [{ label: 'New folder', icon: 'create_new_folder', run: () => setDialog({ kind: 'new-folder' }) }, { label: 'Upload files', icon: 'upload_file', run: () => fileInput.current?.click() }, 'sep' as const] : []),
        ...(items.length ? [{ label: 'Select all', icon: 'select_all', hint: 'Ctrl A', run: () => select(items.map((i) => i.key)) }] : []),
        view === 'grid' ? { label: 'List view', icon: 'list', run: () => router.push(href({ view: 'list' })) } : { label: 'Grid view', icon: 'grid_view', run: () => router.push(href({ view: 'grid' })) },
      ];
    }
    const { list, fileIds, folderIds } = split(menuKeys);
    if (list.length === 0) return [];
    const one = list.length === 1 ? list[0] : null;
    const anyLocked = list.some(lockedOf);
    const fileItems = list.filter((it): it is Extract<Item, { kind: 'file' }> => it.kind === 'file');
    const out: MenuEntry[] = [];
    if (one) out.push({ label: one.kind === 'folder' ? 'Open' : 'Preview', icon: one.kind === 'folder' ? 'folder_open' : 'visibility', hint: 'Enter', run: () => open(one) });
    if (one?.kind === 'file' && !one.file.quarantined) out.push({ label: 'Open in viewer', icon: 'open_in_full', run: () => router.push(`/drive/files/${one.file.id}`) });
    if (fileItems.some((it) => !it.file.quarantined)) out.push({ label: fileItems.length > 1 ? `Download ${count(fileItems.length, 'file')}` : 'Download', icon: 'download', run: () => download(menuKeys) });
    out.push('sep');
    if (one && can.edit && !anyLocked) out.push({ label: 'Rename', icon: 'drive_file_rename_outline', hint: 'F2', run: () => setDialog({ kind: 'rename', item: one }) });
    if (folderIds.length === 0 && can.edit && !anyLocked && !fileItems.some((it) => it.file.quarantined)) out.push({ label: fileIds.length > 1 ? `Make ${fileIds.length} copies` : 'Make a copy', icon: 'file_copy', run: () => void copy(menuKeys) });
    if (can.edit && !anyLocked) out.push({ label: 'Move to…', icon: 'drive_file_move', run: () => setDialog({ kind: 'move', keys: menuKeys }) });
    if (one) out.push({ label: 'Copy link', icon: 'link', run: () => void copyLink(one) });
    if (can.confidential && folderIds.length === 0) {
      const allFlagged = fileItems.every((it) => it.file.confidential);
      out.push({ label: allFlagged ? 'Remove confidential flag' : 'Mark confidential', icon: allFlagged ? 'lock_open' : 'lock', run: () => void flagged(menuKeys, !allFlagged) });
    }
    if (can.delete) out.push('sep', { label: list.length > 1 ? `Delete ${count(list.length)}` : 'Delete', icon: 'delete', hint: 'Del', danger: true, run: () => setDialog({ kind: 'delete', keys: menuKeys }) });
    // No separator at either end or twice in a row.
    return out.filter((e, i, all) => e !== 'sep' || (i > 0 && i < all.length - 1 && all[i - 1] !== 'sep'));
  };

  /* -------------------------------------------------------- keyboard -- */

  const columns = () => {
    if (view === 'list') return 1;
    const tops = [...els.current.values()].map((el) => el.offsetTop);
    return Math.max(1, tops.filter((t) => t === Math.min(...tops)).length);
  };
  const focusItem = (k: Key) => {
    setFocusKey(k);
    els.current.get(k)?.focus();
  };
  const onKey = (e: KeyboardEvent) => {
    if (dialog || menu || (e.target as HTMLElement).closest('input, textarea, select')) return;
    const at = focusKey && byKey.has(focusKey) ? items.findIndex((i) => i.key === focusKey) : -1;
    const current = at >= 0 ? items[at] : null;
    const mod = e.ctrlKey || e.metaKey;
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns(), ArrowUp: -columns() }[e.key];
    if (step !== undefined && items.length) {
      const next = items[Math.min(items.length - 1, Math.max(0, at < 0 ? 0 : at + step))];
      focusItem(next.key);
      if (e.shiftKey) select(range(anchor.current && byKey.has(anchor.current) ? anchor.current : (current?.key ?? next.key), next.key));
      else if (!mod) {
        anchor.current = next.key;
        select([next.key]);
      }
    } else if (e.key === 'Home' || e.key === 'End') {
      if (items.length) focusItem(items[e.key === 'Home' ? 0 : items.length - 1].key);
    } else if (mod && e.key.toLowerCase() === 'a') {
      select(items.map((i) => i.key));
    } else if (e.key === 'Escape' && selected.size) {
      select([]);
    } else if (e.key === 'Enter' && current) {
      open(current);
    } else if (e.key === ' ' && current) {
      const next = new Set(selected);
      if (next.has(current.key)) next.delete(current.key);
      else next.add(current.key);
      anchor.current = current.key;
      select(next);
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && selected.size && can.delete) {
      setDialog({ kind: 'delete', keys: [...selected] });
    } else if (e.key === 'F2' && selected.size === 1 && can.edit) {
      const it = byKey.get([...selected][0])!;
      if (!lockedOf(it)) setDialog({ kind: 'rename', item: it });
    } else if ((e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) && current) {
      const r = els.current.get(current.key)!.getBoundingClientRect();
      openMenuFor(current, r.left + 16, r.top + 24);
    } else return;
    e.preventDefault();
  };

  /* ---------------------------------------------------- drag & drop -- */

  const dragStart = (e: DragEvent, it: Item) => {
    const keys = (selected.has(it.key) ? [...selected] : [it.key]).filter((k) => !lockedOf(byKey.get(k)!));
    if (!can.edit || keys.length === 0) return e.preventDefault();
    if (!selected.has(it.key)) select([it.key]);
    dragKeys.current = keys;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData(DRAG_TYPE, keys.join(','));
    e.dataTransfer.setData('text/plain', keys.map((k) => nameOf(byKey.get(k)!)).join('\n'));
    const ghost = document.createElement('div');
    ghost.className = 'lc-drive-ghost';
    ghost.textContent = keys.length === 1 ? nameOf(byKey.get(keys[0])!) : count(keys.length);
    document.body.append(ghost);
    e.dataTransfer.setDragImage(ghost, -12, -12);
    setTimeout(() => ghost.remove(), 0);
  };
  const dragEnd = () => {
    dragKeys.current = null;
    setDropOn(null);
  };
  /** Where things may be dropped: a folder not being dragged (and not inside one being dragged), never a mirror. */
  const accepts = (e: DragEvent, folder: string | null, mirror = false) => {
    if (mirror) return false;
    if (dragKeys.current) {
      // Dropping where the items already are does nothing (search results come from many folders).
      if (!can.edit || (folder === folderId && !query.q)) return false;
      const moving = dragKeys.current.filter((k) => k.startsWith('d:')).map(idOf);
      if (folder && moving.includes(folder)) return false;
      const t = targets.find((x) => x.value === folder);
      return !(t && t.ancestors.some((a) => moving.includes(a)));
    }
    return e.dataTransfer.types.includes('Files') && (folder !== folderId || can.create);
  };
  const dropTarget = (id: string | null, mirror = false) => ({
    onDragOver: (e: DragEvent) => {
      if (!accepts(e, id, mirror)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = dragKeys.current ? 'move' : 'copy';
      setDropOn(id ?? 'root');
    },
    onDragLeave: (e: DragEvent) => {
      if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setDropOn((d) => (d === (id ?? 'root') ? null : d));
    },
    onDrop: (e: DragEvent) => {
      if (!accepts(e, id, mirror)) return;
      e.preventDefault();
      e.stopPropagation();
      setDropOn(null);
      const keys = dragKeys.current;
      dragKeys.current = null;
      if (keys) {
        if (id !== folderId || query.q) void moveTo(keys, id);
      } else void uploadFiles(Array.from(e.dataTransfer.files), id);
    },
  });

  /* ------------------------------------------------------------ view -- */

  const itemProps = (it: Item, i: number) => {
    const isSel = selected.has(it.key);
    const folder = it.kind === 'folder' ? it.folder : null;
    return {
      ref: (el: HTMLElement | null) => {
        if (el) els.current.set(it.key, el);
        else els.current.delete(it.key);
      },
      'data-drive-item': it.key,
      role: 'option',
      'aria-selected': isSel,
      tabIndex: focusKey === it.key || (!focusKey && i === 0) ? 0 : -1,
      title: nameOf(it),
      draggable: can.edit && !lockedOf(it),
      onPointerDown: (e: ReactPointerEvent) => (pointerType.current = e.pointerType),
      onClick: (e: MouseEvent) => clickItem(e, it),
      onDoubleClick: () => open(it),
      onContextMenu: (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        openMenuFor(it, e.clientX, e.clientY);
      },
      onFocus: () => setFocusKey(it.key),
      onDragStart: (e: DragEvent) => dragStart(e, it),
      onDragEnd: dragEnd,
      ...(folder ? dropTarget(folder.id, folder.mirror) : {}),
    };
  };
  const moreButton = (it: Item) => (
    <button
      type="button"
      className="lc-drive-more"
      aria-label={`More actions for ${nameOf(it)}`}
      title="More actions"
      tabIndex={-1}
      onClick={(e) => {
        e.stopPropagation();
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        openMenuFor(it, r.left, r.bottom + 4);
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <Icon name="more_vert" size={18} />
    </button>
  );

  const selList = split(selected).list;
  const selFiles = selList.filter((it) => it.kind === 'file');
  const selLocked = selList.some(lockedOf);
  const single = selList.length === 1 ? selList[0] : null;

  return (
    <>
      <div className="lc-toolbar">
        <nav className="lc-crumb lc-drive-crumbs" aria-label="Folder path">
          <Link href={folderHref(null)} className={cx('lc-drive-crumb', dropOn === 'root' && 'is-drop')} {...dropTarget(null)}>
            Drive
          </Link>
          {crumbs.map((b) => (
            <span key={b.id} style={{ display: 'contents' }}>
              <Icon name="chevron_right" size={14} />
              <Link href={folderHref(b.id)} className={cx('lc-drive-crumb', dropOn === b.id && 'is-drop')} {...dropTarget(b.id)}>
                {b.name}
              </Link>
            </span>
          ))}
        </nav>
        {/* Elements made on the server sit in keyed fragments: among siblings, React wants a key for them. */}
        <Fragment key="end">{toolbarEnd}</Fragment>
      </div>
      <Fragment key="banner">{banner}</Fragment>
      {selected.size > 0 ? (
        <div className="lc-drive-selbar" role="toolbar" aria-label="Selection">
          <button type="button" className="lc-fv-tool" onClick={() => select([])} title="Clear selection (Esc)" aria-label="Clear selection">
            <Icon name="close" size={18} />
          </button>
          <strong className="lc-drive-selcount">{selected.size} selected</strong>
          <span className="lc-drive-selsep" />
          {selFiles.length > 0 && (
            <button type="button" className="lc-fv-tool" onClick={() => download(selected)} title="Download" aria-label="Download">
              <Icon name="download" size={18} />
            </button>
          )}
          {can.edit && !selLocked && (
            <button type="button" className="lc-fv-tool" onClick={() => setDialog({ kind: 'move', keys: [...selected] })} title="Move to…" aria-label="Move">
              <Icon name="drive_file_move" size={18} />
            </button>
          )}
          {single && can.edit && !selLocked && (
            <button type="button" className="lc-fv-tool" onClick={() => setDialog({ kind: 'rename', item: single })} title="Rename (F2)" aria-label="Rename">
              <Icon name="drive_file_rename_outline" size={18} />
            </button>
          )}
          {single && (
            <button type="button" className="lc-fv-tool" onClick={() => void copyLink(single)} title="Copy link" aria-label="Copy link">
              <Icon name="link" size={18} />
            </button>
          )}
          {can.delete && (
            <button type="button" className="lc-fv-tool" onClick={() => setDialog({ kind: 'delete', keys: [...selected] })} title="Delete (Del)" aria-label="Delete">
              <Icon name="delete" size={18} />
            </button>
          )}
          <button
            type="button"
            className="lc-fv-tool"
            title="More actions"
            aria-label="More actions"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setMenu({ x: r.left, y: r.bottom + 4, on: 'items' });
            }}
          >
            <Icon name="more_vert" size={18} />
          </button>
          {busy && <Spinner />}
        </div>
      ) : (
        <div className="lc-summary lc-drive-summary">
          <Fragment key="summary">{summary}</Fragment>
          {uploading > 0 && (
            <span className="lc-row" style={{ gap: 6 }}>
              <Spinner /> Uploading {count(uploading, 'file')}…
            </span>
          )}
          {busy && <Spinner />}
        </div>
      )}
      <Fragment key="upload">{upload}</Fragment>
      <div
        ref={area}
        className={cx('lc-drive-area', dropOn === (folderId ?? 'root') && 'is-drop')}
        tabIndex={-1}
        role="listbox"
        aria-multiselectable
        aria-label={crumbs.at(-1)?.name ?? 'Drive'}
        onPointerDown={startBox}
        onKeyDown={onKey}
        onContextMenu={(e) => {
          if ((e.target as HTMLElement).closest('[data-drive-item]')) return;
          e.preventDefault();
          select([]);
          setMenu({ x: e.clientX, y: e.clientY, on: 'background' });
        }}
        {...(query.q ? {} : dropTarget(folderId))}
      >
        {items.length === 0 ? (
          <Fragment key="empty">{empty}</Fragment>
        ) : view === 'grid' ? (
          <div className="lc-file-grid">
            {items.map((it, i) => (
              <div key={it.key} className={cx('lc-file-tile', 'lc-drive-item', selected.has(it.key) && 'is-selected', it.kind === 'folder' && dropOn === it.folder.id && 'is-drop')} {...itemProps(it, i)}>
                <span className="lc-file-thumb">
                  {it.kind === 'folder' ? <Icon name={it.folder.mirror ? 'drive_folder_upload' : 'folder'} /> : it.file.thumb ? <img src={it.file.thumb} alt="" draggable={false} /> : <Icon name={it.file.icon} />}
                </span>
                {selected.has(it.key) && <Icon name="check_circle" className="lc-drive-check" size={20} />}
                <span className="lc-file-meta">
                  <span className="lc-ellipsis" style={{ fontWeight: 600, fontSize: 13 }}>
                    {nameOf(it)}
                  </span>
                  <span className="lc-muted lc-mono" style={{ fontSize: 11 }}>
                    {it.kind === 'folder' ? 'Folder' : `${fmt.bytes(it.file.size)} · ${fmt.shortDate(it.file.createdAt)}${it.file.confidential ? ' · CONFIDENTIAL' : ''}`}
                  </span>
                </span>
                {moreButton(it)}
              </div>
            ))}
          </div>
        ) : (
          <div className="lc-list lc-drive-list">
            <div className="lc-drive-row is-head" aria-hidden>
              <span />
              <span>Name</span>
              <span className="lc-drive-col-size">Size</span>
              <span className="lc-drive-col-date">Added</span>
              <span />
            </div>
            {items.map((it, i) => (
              <div key={it.key} className={cx('lc-drive-row', 'lc-drive-item', selected.has(it.key) && 'is-selected', it.kind === 'folder' && dropOn === it.folder.id && 'is-drop')} {...itemProps(it, i)}>
                <Icon name={it.kind === 'folder' ? (it.folder.mirror ? 'drive_folder_upload' : 'folder') : it.file.icon} />
                <span className="lc-ellipsis">
                  {nameOf(it)}
                  {it.kind === 'file' && it.file.confidential && <Icon name="lock" size={14} className="lc-drive-lock" title="Confidential" />}
                </span>
                <span className="lc-mono lc-muted lc-drive-col-size">{it.kind === 'file' ? fmt.bytes(it.file.size) : '—'}</span>
                <span className="lc-mono lc-muted lc-drive-col-date">{it.kind === 'file' ? fmt.shortDate(it.file.createdAt) : ''}</span>
                {moreButton(it)}
              </div>
            ))}
          </div>
        )}
        {box && <div className="lc-drive-marquee" style={{ left: box.x, top: box.y, width: box.w, height: box.h }} />}
      </div>
      <input
        ref={fileInput}
        type="file"
        hidden
        multiple
        onChange={(e) => {
          const list = Array.from(e.target.files ?? []);
          e.target.value = '';
          void uploadFiles(list, folderId);
        }}
      />
      {menu && <ContextMenu x={menu.x} y={menu.y} entries={entries()} onClose={closeMenu} />}
      {dialog?.kind === 'rename' && <NameDialog title={`Rename ${dialog.item.kind}`} initial={nameOf(dialog.item)} selectBase={dialog.item.kind === 'file'} submitLabel="Rename" onClose={() => setDialog(null)} onSubmit={async (name) => {
        await api(dialog.item.kind === 'folder' ? `/drive/folders/${idOf(dialog.item.key)}` : `/drive/files/${idOf(dialog.item.key)}`, { method: 'PATCH', body: { name } });
        toast('Renamed');
        router.refresh();
      }} />}
      {dialog?.kind === 'new-folder' && <NameDialog title="New folder" initial="Untitled folder" submitLabel="Create" onClose={() => setDialog(null)} onSubmit={async (name) => {
        await api('/drive/folders', { body: { name, parentId: folderId } });
        toast('Folder created');
        router.refresh();
      }} />}
      {dialog?.kind === 'move' && <MoveDialog keys={dialog.keys} items={split(dialog.keys).list} here={query.q ? undefined : folderId} targets={targets} topLevel={can.topLevel} onClose={() => setDialog(null)} onMove={(to) => moveTo(dialog.keys, to)} />}
      {dialog?.kind === 'delete' && <DeleteDialog items={split(dialog.keys).list} onClose={() => setDialog(null)} onDelete={() => remove(dialog.keys)} />}
    </>
  );
}

/* ------------------------------------------------------------ menu -- */

function ContextMenu({ x, y, entries, onClose }: { x: number; y: number; entries: MenuEntry[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    // Keep the whole menu on screen: flip left or up when it would spill over.
    setPos({ left: Math.max(8, x + width > window.innerWidth - 8 ? x - width : x), top: Math.max(8, y + height > window.innerHeight - 8 ? Math.max(8, y - height) : y) });
    el.querySelector<HTMLButtonElement>('button')?.focus();
  }, [x, y]);
  useEffect(() => {
    const away = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Tab') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', key);
    window.addEventListener('resize', onClose);
    window.addEventListener('blur', onClose);
    window.addEventListener('scroll', onClose, true);
    return () => {
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('keydown', key);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('blur', onClose);
      window.removeEventListener('scroll', onClose, true);
    };
  }, [onClose]);
  const onKey = (e: KeyboardEvent) => {
    const buttons = [...(ref.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const to = e.key === 'ArrowDown' ? at + 1 : e.key === 'ArrowUp' ? at - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    buttons.at(to % buttons.length)?.focus();
  };
  if (entries.length === 0) return null;
  return createPortal(
    <div ref={ref} className="lc-ctxmenu" role="menu" style={pos} onKeyDown={onKey} onContextMenu={(e) => e.preventDefault()}>
      {entries.map((e, i) =>
        e === 'sep' ? (
          <div key={`sep-${i}`} className="lc-ctxmenu-sep" role="separator" />
        ) : (
          <button
            key={e.label}
            type="button"
            role="menuitem"
            className={cx('lc-ctxmenu-item', e.danger && 'is-danger')}
            onClick={() => {
              onClose();
              e.run();
            }}
          >
            <Icon name={e.icon} size={18} />
            <span>{e.label}</span>
            {e.hint && <kbd className="lc-ctxmenu-hint">{e.hint}</kbd>}
          </button>
        ),
      )}
    </div>,
    document.body,
  );
}

/* --------------------------------------------------------- dialogs -- */

function NameDialog({ title, initial, selectBase, submitLabel, onSubmit, onClose }: { title: string; initial: string; selectBase?: boolean; submitLabel: string; onSubmit: (name: string) => Promise<void>; onClose: () => void }) {
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The modal mounts a render later than this dialog, so focus when the box itself appears.
  const primed = useRef(false);
  const input = useCallback(
    (el: HTMLInputElement | null) => {
      if (!el || primed.current) return;
      primed.current = true;
      el.focus();
      // Like Google Drive: the name is selected, without its extension.
      const dot = selectBase ? initial.lastIndexOf('.') : -1;
      el.setSelectionRange(0, dot > 0 ? dot : initial.length);
    },
    [initial, selectBase],
  );
  const submit = async () => {
    const value = name.trim();
    if (!value) return setError('Give it a name');
    if (value === initial) return onClose();
    setBusy(true);
    try {
      await onSubmit(value);
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Modal open title={title} onClose={onClose} footer={<><Button label="Cancel" onClick={onClose} /><Button label={submitLabel} variant="primary" loading={busy} onClick={submit} /></>}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label className="lc-field">
          <span className="lc-field-label">Name</span>
          <input ref={input} className="lc-input" value={name} maxLength={250} aria-invalid={Boolean(error)} onChange={(e) => (setName(e.target.value), setError(null))} />
          {error && <span className="lc-field-error">{error}</span>}
        </label>
      </form>
    </Modal>
  );
}

function MoveDialog({ keys, items, here, targets, topLevel, onMove, onClose }: { keys: Key[]; items: Item[]; here: string | null | undefined; targets: MoveTarget[]; topLevel: boolean; onMove: (to: string | null) => Promise<boolean>; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [chosen, setChosen] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const moving = keys.filter((k) => k.startsWith('d:')).map(idOf);
  // A folder can't go inside itself or anything under it.
  const options = [...(topLevel ? [{ value: '', label: 'Drive (top level)', ancestors: [] as string[] }] : []), ...targets].filter((t) => !moving.includes(t.value) && !t.ancestors.some((a) => moving.includes(a)) && t.label.toLowerCase().includes(q.trim().toLowerCase()));
  const go = async (to: string | null) => {
    setBusy(true);
    if (await onMove(to)) onClose();
    else setBusy(false);
  };
  return (
    <Modal
      open
      title={`Move ${items.length === 1 ? `“${nameOf(items[0])}”` : count(items.length)}`}
      description="Choose the folder to move to. You can also drag items onto a folder, or onto the path above the list."
      onClose={onClose}
      footer={<><Button label="Cancel" onClick={onClose} /><Button label="Move here" variant="primary" disabled={chosen === undefined} loading={busy} onClick={() => chosen !== undefined && void go(chosen)} /></>}
    >
      <input className="lc-input" placeholder="Find a folder" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      <div className="lc-drive-picker" role="listbox" aria-label="Folders">
        {options.length === 0 && <p className="lc-muted" style={{ padding: 12, margin: 0 }}>No folder matches.</p>}
        {options.map((t) => {
          const value = t.value || null;
          const current = here !== undefined && value === here;
          return (
            <button
              key={t.value || 'root'}
              type="button"
              role="option"
              aria-selected={chosen === value}
              disabled={current}
              className={cx('lc-drive-pick', chosen === value && 'is-chosen')}
              onClick={() => setChosen(value)}
              onDoubleClick={() => !busy && void go(value)}
            >
              <Icon name={value ? 'folder' : 'home_storage'} size={18} />
              <span className="lc-ellipsis">{t.label}</span>
              {current && <span className="lc-muted lc-mono" style={{ marginLeft: 'auto', fontSize: 11 }}>CURRENT</span>}
            </button>
          );
        })}
      </div>
    </Modal>
  );
}

function DeleteDialog({ items, onDelete, onClose }: { items: Item[]; onDelete: () => Promise<boolean>; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const hasFolders = items.some((it) => it.kind === 'folder');
  const go = async () => {
    setBusy(true);
    if (await onDelete()) onClose();
    else setBusy(false);
  };
  return (
    <Modal
      open
      title={items.length === 1 ? `Delete “${nameOf(items[0])}”?` : `Delete ${count(items.length)}?`}
      onClose={onClose}
      footer={<><Button label="Cancel" onClick={onClose} /><Button label="Delete" icon="delete" variant="danger" loading={busy} onClick={() => void go()} /></>}
    >
      {items.length > 1 && (
        <ul className="lc-drive-doomed">
          {items.slice(0, 6).map((it) => (
            <li key={it.key}>
              <Icon name={it.kind === 'folder' ? 'folder' : it.file.icon} size={16} />
              <span className="lc-ellipsis">{nameOf(it)}</span>
            </li>
          ))}
          {items.length > 6 && <li className="lc-muted">and {count(items.length - 6, 'more item')}</li>}
        </ul>
      )}
      <p className="lc-note">
        {hasFolders ? 'Folders are deleted with everything inside them. ' : ''}
        This can’t be undone.
      </p>
    </Modal>
  );
}
