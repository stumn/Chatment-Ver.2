import { useState, useEffect, useRef, useCallback } from 'react';
import { LoroDoc } from 'loro-crdt';
import { createDoc, getAllNodes } from '../loro/schema';
import {
  initUndoManager,
  setupUndoKeyBindings,
  destroyUndoManager,
  getUndoManager,
  undo as loroUndo,
  redo as loroRedo,
  getNextUndoItem,
  getNextRedoItem,
  resolveTargetInfo,
  type UndoRedoTargetInfo,
} from '../loro/undo-manager';
import { loadSnapshot, createAutoSave } from '../loro/local-storage';
import {
  initSyncClient,
  getSocketId,
  login,
  type ConnectionState,
  type RoomStatus,
  type RoomError,
} from '../loro/sync-client';
import type { StreamNodeWithIndex } from '../types';

export function useLoroDoc(
  userName: string | null,
  docId: string,
  isAdmin?: boolean,
  initialRoomStatus: RoomStatus = 'open',
) {
  const docRef = useRef<LoroDoc | null>(null);
  const [nodes, setNodes] = useState<StreamNodeWithIndex[]>([]);
  const [connectionState, setConnectionState] = useState<ConnectionState>('disconnected');
  const [userCount, setUserCount] = useState<number>(0);
  const [ratios, setRatios] = useState<{ id: string; ratio: number; docId: string; userName?: string }[]>([]);
  // ルームの状態。終了・非公開なら閲覧のみ（管理者も書き込めない）
  const [roomStatus, setRoomStatus] = useState<RoomStatus>(initialRoomStatus);
  const isReadOnly = roomStatus !== 'open';
  const isReadOnlyRef = useRef(isReadOnly);
  isReadOnlyRef.current = isReadOnly;
  // ルームに入れなかった理由（存在しない・非公開）
  const [roomError, setRoomError] = useState<RoomError | null>(null);
  // サーバーでの読み込み・保存がうまくいっていない
  const [hasSyncProblem, setHasSyncProblem] = useState(false);
  const [ratioBands, setRatioBands] = useState<number[]>([]);
  const [isReady, setIsReady] = useState(false);
  const [hasReceivedServerSnapshot, setHasReceivedServerSnapshot] = useState(false);
  const autoSaveRef = useRef<ReturnType<typeof createAutoSave> | null>(null);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [nextUndoTarget, setNextUndoTarget] = useState<UndoRedoTargetInfo | null>(null);
  const [nextRedoTarget, setNextRedoTarget] = useState<UndoRedoTargetInfo | null>(null);
  const nodesRef = useRef<StreamNodeWithIndex[]>([]);

  const updateUndoRedoStatus = useCallback((customNodes?: StreamNodeWithIndex[]) => {
    const um = getUndoManager();
    const currentNodes = customNodes || nodesRef.current;
    if (um) {
      const u = um.canUndo();
      const r = um.canRedo();
      setCanUndo(u);
      setCanRedo(r);
      setNextUndoTarget(u ? resolveTargetInfo(getNextUndoItem(), currentNodes) : null);
      setNextRedoTarget(r ? resolveTargetInfo(getNextRedoItem(), currentNodes) : null);
    } else {
      setCanUndo(false);
      setCanRedo(false);
      setNextUndoTarget(null);
      setNextRedoTarget(null);
    }
  }, []);

  const refreshNodes = useCallback(() => {
    if (!docRef.current) return;
    const allNodes = getAllNodes(docRef.current);
    nodesRef.current = allNodes;
    setNodes(allNodes);
    return allNodes;
  }, []);

  // ブラウザ内への保存を予約する。サーバーへの送信は sync-client の
  // subscribeLocalUpdates が自分の変更ごとに差分を送るので、ここでは行わない。
  const triggerSave = useCallback(() => {
    if (!docRef.current) return;
    const doc = docRef.current;
    autoSaveRef.current?.(() => (doc.isDetached() ? null : doc.export({ mode: 'snapshot' })));
  }, []);

  useEffect(() => {
    // 1. Create LoroDoc
    const doc = createDoc();
    docRef.current = doc;
    setHasReceivedServerSnapshot(false);

    // 2. Load from LocalStorage
    const saved = loadSnapshot(docId);
    if (saved) {
      try {
        doc.import(saved);
        console.log(`[App] Restored from LocalStorage (docId: ${docId})`);
      } catch (err) {
        console.warn(`[App] Failed to restore from LocalStorage (docId: ${docId}):`, err);
      }
    }

    // 3. Init UndoManager
    initUndoManager(doc);
    // 閲覧のみのときは Ctrl+Z / Ctrl+Y でも文書を変えない
    const cleanupKeys = setupUndoKeyBindings(() => !isReadOnlyRef.current);

    // 4. Auto-save
    autoSaveRef.current = createAutoSave(docId, 500);

    // 5. Subscribe to changes
    const unsubscribe = doc.subscribe((event) => {
      const nextNodes = refreshNodes();
      updateUndoRedoStatus(nextNodes);
      // Auto-save and broadcast local edits (like typing, D&D, or Undo/Redo)
      // Do not save when the document is in a detached / historical state
      if (event.by === 'local' && !doc.isDetached()) {
        triggerSave();
      }
    });
    const cleanupSync = initSyncClient({
      doc,
      docId,
      isAdmin,
      onRemoteUpdate: () => {
        refreshNodes();
      },
      onSnapshotReceived: () => setHasReceivedServerSnapshot(true),
      onConnectionChange: (state) => {
        setConnectionState(state);
        if (state === 'connected' && userName) {
          const attribute = localStorage.getItem('compact-chatment-user-attribute') ?? '';
          const ageGroup = localStorage.getItem('compact-chatment-user-age') ?? '';
          login(userName, attribute, ageGroup);
        }
      },
      onUserCountChange: setUserCount,
      onRatioChange: (ratioArray) => {
        const myId = getSocketId();
        setRatios(ratioArray.filter(r => r.id !== myId));
      },
      onRatioBandsChange: (bands) => {
        setRatioBands(bands);
      },
      onRoomStatusChange: setRoomStatus,
      onRoomError: setRoomError,
      onSyncProblemChange: setHasSyncProblem,
    });

    // 7. Initial render
    refreshNodes();
    updateUndoRedoStatus();
    setIsReady(true);
    return () => {
      cleanupKeys();
      cleanupSync();
      unsubscribe();
      destroyUndoManager();
      docRef.current = null;
      setIsReady(false);
      setUserCount(0);
    };
  }, [refreshNodes, docId, userName, isAdmin]);

  return {
    doc: docRef.current,
    nodes,
    connectionState,
    userCount,
    isReady,
    hasReceivedServerSnapshot,
    refreshNodes,
    triggerSave,
    docId,
    ratios,
    ratioBands,
    canUndo,
    canRedo,
    nextUndoTarget,
    nextRedoTarget,
    roomStatus,
    isReadOnly,
    roomError,
    hasSyncProblem,
    undo: useCallback(() => {
      if (isReadOnlyRef.current) return { success: false, target: null };
      const nextItem = getNextUndoItem();
      const targetInfo = resolveTargetInfo(nextItem, nodesRef.current);
      const res = loroUndo();
      const updatedNodes = refreshNodes();
      updateUndoRedoStatus(updatedNodes);
      return { success: res.success, target: targetInfo };
    }, [refreshNodes, updateUndoRedoStatus]),
    redo: useCallback(() => {
      if (isReadOnlyRef.current) return { success: false, target: null };
      const nextItem = getNextRedoItem();
      const targetInfo = resolveTargetInfo(nextItem, nodesRef.current);
      const res = loroRedo();
      const updatedNodes = refreshNodes();
      updateUndoRedoStatus(updatedNodes);
      return { success: res.success, target: targetInfo };
    }, [refreshNodes, updateUndoRedoStatus]),
  };
}
