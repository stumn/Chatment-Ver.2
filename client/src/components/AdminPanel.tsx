import React, { useState, useEffect } from 'react';
import '../../styles/admin.css';
import { createDoc, getAllNodes } from '../loro/schema';
import { ExportDialog } from './ExportDialog';
import type { StreamNodeWithIndex } from '../types';
import { isPersonalMode, personalUrl } from '../utils/personalMode';

/**
 * 管理画面から各ページへのリンク。1人用モードでは同じタブで移り（アドレスは personalHref）、
 * それ以外は今までどおり新しいタブで開く（アドレスは normalHref）。
 */
function pageLinkProps(normalHref: string, personalHref: string) {
  return isPersonalMode()
    ? { href: personalHref }
    : { href: normalHref, target: '_blank', rel: 'noopener noreferrer' };
}

interface Room {
  _id: string;
  docId: string;
  title: string;
  status: 'open' | 'closed' | 'hidden';
  expectedParticipants?: number;
  summaryPublic?: boolean;
  userIds: string[];
  createdAt: string;
  updatedAt: string;
}

export const AdminPanel: React.FC = () => {
  const [rooms, setRooms] = useState<Room[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isHiddenExpanded, setIsHiddenExpanded] = useState(false);

  // 新規作成ダイアログ用
  const [isCreating, setIsCreating] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newParticipants, setNewParticipants] = useState('50');
  const [createError, setCreateError] = useState<string | null>(null);
  const [exportState, setExportState] = useState<{ docId: string; title: string; nodes: StreamNodeWithIndex[] } | null>(null);
  const [isExportLoading, setIsExportLoading] = useState(false);

  const fetchRooms = async () => {
    try {
      setIsLoading(true);
      const res = await fetch('/api/rooms');
      if (!res.ok) throw new Error('ルーム一覧の取得に失敗しました。');
      const data = await res.json();
      setRooms(data);
      setError(null);
    } catch (err: any) {
      setError(err.message || 'エラーが発生しました。');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchRooms();
  }, []);

  const handleCreateRoom = async () => {
    try {
      setCreateError(null);
      const trimmedParticipants = newParticipants.trim();
      if (!trimmedParticipants) {
        setCreateError('想定参加者数は必須入力です。');
        return;
      }

      const parsed = parseInt(trimmedParticipants, 10);
      if (isNaN(parsed)) {
        setCreateError('想定参加者数には有効な整数を入力してください。');
        return;
      }

      // 範囲外(最小2、最大1000)は最も近い値に丸める
      const expectedParticipants = Math.max(2, Math.min(1000, Math.round(parsed)));

      const res = await fetch('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: newTitle.trim(),
          expectedParticipants,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || 'ルームの作成に失敗しました。');
      }
      const newRoom = await res.json();
      setRooms(prev => [newRoom, ...prev]);
      setNewTitle('');
      setNewParticipants('50');
      setCreateError(null);
      setIsCreating(false);
    } catch (err: any) {
      setCreateError(err.message || 'エラーが発生しました。');
    }
  };

  const handleUpdateStatus = async (roomId: string, newStatus: 'open' | 'closed' | 'hidden') => {
    try {
      const res = await fetch(`/api/rooms/${roomId}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: newStatus }),
      });
      if (!res.ok) throw new Error('ステータスの更新に失敗しました。');
      const updated = await res.json();
      setRooms(prev => prev.map(r => r.docId === roomId ? updated : r));
    } catch (err: any) {
      alert(err.message || 'エラーが発生しました。');
    }
  };

  // 参加者にサマリーを見せるかの切り替え（初期値はオフ）
  const handleToggleSummary = async (roomId: string, summaryPublic: boolean) => {
    try {
      const res = await fetch(`/api/rooms/${roomId}/summary-visibility`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ summaryPublic }),
      });
      if (!res.ok) throw new Error('サマリーの公開設定の更新に失敗しました。');
      const updated = await res.json();
      setRooms(prev => prev.map(r => r.docId === roomId ? updated : r));
    } catch (err: any) {
      alert(err.message || 'エラーが発生しました。');
    }
  };

  const openRooms = rooms.filter(r => r.status === 'open');
  const closedRooms = rooms.filter(r => r.status === 'closed');
  const hiddenRooms = rooms.filter(r => r.status === 'hidden');

  const formatDate = (dateStr: string) => {
    try {
      const d = new Date(dateStr);
      return d.toLocaleString('ja-JP', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return dateStr;
    }
  };

  const handleExport = async (room: Room) => {
    try {
      setIsExportLoading(true);
      const res = await fetch(`/api/snapshot/${encodeURIComponent(room.docId)}?admin=true`);
      if (!res.ok) {
        if (res.status === 404) {
          throw new Error('ルームが見つかりません。');
        }
        throw new Error('ルームの内容の取得に失敗しました。');
      }
      const snapshot = await res.arrayBuffer();
      const doc = createDoc();
      doc.import(new Uint8Array(snapshot));
      setExportState({ docId: room.docId, title: room.title || 'Chatment', nodes: getAllNodes(doc) });
    } catch (err: any) {
      alert(err.message || 'コピー中にエラーが発生しました。');
    } finally {
      setIsExportLoading(false);
    }
  };

  const RoomRow = ({ room, statusBadge, actions }: { room: Room; statusBadge: React.ReactNode; actions: React.ReactNode }) => (
    <tr key={room.docId}>
      <td>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
          <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{room.title || <em style={{ color: 'var(--text-muted)' }}>タイトルなし</em>}</span>
          <span style={{ fontSize: 'var(--font-size-xs)', color: 'var(--text-muted)', fontFamily: 'monospace' }}>{room.docId}</span>
        </div>
      </td>
      <td>{statusBadge}</td>
      <td>
        <div>{room.userIds?.length || 0}人</div>
        <div style={{ fontSize: 'var(--font-size-xs)', color: 'var(--text-muted)' }}>想定: {room.expectedParticipants || 50}人</div>
      </td>
      <td>{formatDate(room.updatedAt)}</td>
      <td>
        <div className="action-buttons">
          <button className="btn-action btn-action--copy" onClick={() => handleExport(room)} disabled={isExportLoading}>
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 3v12" />
              <path d="m7 10 5 5 5-5" />
              <path d="M5 21h14" />
            </svg>
            持ち出す
          </button>
          <a
            className="btn-action"
            {...pageLinkProps(`/?view=summary&admin=true#${room.docId}`, personalUrl(room.docId, { view: 'summary', admin: 'true' }))}
            title={isPersonalMode() ? 'サマリーを開く（管理者として）' : 'サマリーを新しいタブで開く（管理者として）'}
          >
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
            </svg>
            サマリー
          </a>
          {actions}
        </div>
        <label className="summary-public-toggle" title="オンにすると、参加者のヘッダーにサマリーのボタンが出て、参加者も見られるようになります">
          <input
            type="checkbox"
            checked={!!room.summaryPublic}
            onChange={(e) => handleToggleSummary(room.docId, e.target.checked)}
          />
          サマリーを参加者に公開
        </label>
      </td>
    </tr>
  );

  return (
    <div className="admin-layout">
      <div className="admin-container">
        <div className="admin-header">
          <div className="admin-title-group">
            <h1 className="admin-title">Chatment 管理画面</h1>
          </div>
          <div className="admin-actions">
            <button className="btn-primary" onClick={() => setIsCreating(true)}>
              <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                <path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/>
              </svg>
              新規ルーム作成
            </button>
          </div>
        </div>

        {/* 新規作成ダイアログ */}
        {isCreating && (
          <div style={{
            background: 'var(--bg-elevated)',
            border: '1px solid var(--border-medium)',
            borderRadius: 'var(--radius-lg)',
            padding: 'var(--space-xl)',
            display: 'flex',
            flexDirection: 'column',
            gap: 'var(--space-md)',
            boxShadow: 'var(--shadow-lg)',
          }}>
            <h3 style={{ fontSize: 'var(--font-size-lg)', fontWeight: 600 }}>新規ルーム作成</h3>
            <div>
              <label style={{ fontSize: 'var(--font-size-sm)', color: 'var(--text-secondary)', display: 'block', marginBottom: '6px' }}>
                ルームタイトル
              </label>
              <input
                type="text"
                value={newTitle}
                onChange={e => setNewTitle(e.target.value)}
                placeholder="例: 2024年度 後期ゼミ"
                maxLength={60}
                autoFocus
                onKeyDown={e => { if (e.key === 'Enter') handleCreateRoom(); if (e.key === 'Escape') setIsCreating(false); }}
                style={{
                  width: '100%',
                  padding: '10px 14px',
                  background: 'var(--bg-tertiary)',
                  border: '1px solid var(--border-medium)',
                  borderRadius: 'var(--radius-md)',
                  color: 'var(--text-primary)',
                  fontSize: 'var(--font-size-base)',
                  outline: 'none',
                }}
              />
            </div>
            <div>
              <label style={{ fontSize: 'var(--font-size-sm)', color: 'var(--text-secondary)', display: 'block', marginBottom: '4px' }}>
                想定参加者数 (目安) <span style={{ color: 'var(--color-danger)', fontSize: 'var(--font-size-xs)' }}>*必須</span>
              </label>
              <p style={{ fontSize: 'var(--font-size-xs)', color: 'var(--text-muted)', marginBottom: '6px' }}>
                リアクションの濃さの基準になります。実際の人数が違っても使えます
              </p>
              <input
                type="number"
                min={2}
                max={1000}
                step={1}
                value={newParticipants}
                onChange={e => { setNewParticipants(e.target.value); setCreateError(null); }}
                placeholder="50"
                onKeyDown={e => { if (e.key === 'Enter') handleCreateRoom(); if (e.key === 'Escape') { setIsCreating(false); setCreateError(null); } }}
                style={{
                  width: '100%',
                  padding: '10px 14px',
                  background: 'var(--bg-tertiary)',
                  border: createError ? '1px solid var(--color-danger)' : '1px solid var(--border-medium)',
                  borderRadius: 'var(--radius-md)',
                  color: 'var(--text-primary)',
                  fontSize: 'var(--font-size-base)',
                  outline: 'none',
                }}
              />
            </div>
            {createError && (
              <div style={{ color: 'var(--color-danger)', fontSize: 'var(--font-size-xs)', padding: '4px 0' }}>
                ⚠️ {createError}
              </div>
            )}
            <div style={{ display: 'flex', gap: 'var(--space-md)', justifyContent: 'flex-end' }}>
              <button className="btn-secondary" onClick={() => { setIsCreating(false); setNewTitle(''); setNewParticipants('50'); setCreateError(null); }}>キャンセル</button>
              <button className="btn-primary" onClick={handleCreateRoom}>作成する</button>
            </div>
          </div>
        )}

        {error && <div style={{ color: '#ef4444', padding: '16px', background: 'rgba(239,68,68,0.1)', borderRadius: '8px' }}>{error}</div>}

        {isLoading ? (
          <div className="empty-state">読み込み中...</div>
        ) : (
          <>
            {/* 稼働中 (open) リスト */}
            <div className="admin-section">
              <h2 className="section-title">
                稼働中ルーム (open)
                <span style={{ fontSize: 'var(--font-size-sm)', color: 'var(--text-muted)' }}>({openRooms.length}件)</span>
              </h2>
              {openRooms.length === 0 ? (
                <div className="empty-state">稼働中のルームはありません。</div>
              ) : (
                <div className="rooms-table-wrapper">
                  <table className="rooms-table">
                    <thead>
                      <tr>
                        <th>タイトル / ルームID</th>
                        <th>ステータス</th>
                        <th>参加ユーザー数</th>
                        <th>最終更新日時</th>
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {openRooms.map(room => (
                        <RoomRow
                          key={room.docId}
                          room={room}
                          statusBadge={
                            <>
                              <span className="status-badge status-badge--open">稼働中</span>
                              <a {...pageLinkProps(`#${room.docId}`, personalUrl(room.docId))} className="room-link" style={{ marginLeft: '8px', fontSize: 'var(--font-size-xs)' }}>
                                入室
                                <svg viewBox="0 0 24 24" width="10" height="10" fill="currentColor" style={{ marginLeft: '2px' }}>
                                  <path d="M19 19H5V5h7V3H5c-1.11 0-2 .9-2 2v14c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2v-7h-2v7zM14 3v2h3.59l-9.83 9.83 1.41 1.41L19 6.41V10h2V3h-7z"/>
                                </svg>
                              </a>
                            </>
                          }
                          actions={
                            <button className="btn-action" onClick={() => handleUpdateStatus(room.docId, 'closed')}>
                              終了する
                            </button>
                          }
                        />
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* 終了 (closed) リスト */}
            <div className="admin-section">
              <h2 className="section-title">
                終了したルーム (closed)
                <span style={{ fontSize: 'var(--font-size-sm)', color: 'var(--text-muted)' }}>({closedRooms.length}件)</span>
              </h2>
              {closedRooms.length === 0 ? (
                <div className="empty-state">終了したルームはありません。</div>
              ) : (
                <div className="rooms-table-wrapper">
                  <table className="rooms-table">
                    <thead>
                      <tr>
                        <th>タイトル / ルームID</th>
                        <th>ステータス</th>
                        <th>参加ユーザー数</th>
                        <th>最終更新日時</th>
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {closedRooms.map(room => (
                        <RoomRow
                          key={room.docId}
                          room={room}
                          statusBadge={
                            <>
                              <span className="status-badge status-badge--closed">終了</span>
                              <a {...pageLinkProps(`#${room.docId}?admin=true`, personalUrl(room.docId, { admin: 'true' }))} className="room-link" style={{ marginLeft: '8px', fontSize: 'var(--font-size-xs)' }}>
                                プレビュー
                              </a>
                            </>
                          }
                          actions={
                            <>
                              <button className="btn-action btn-action--primary" onClick={() => handleUpdateStatus(room.docId, 'open')}>
                                再稼働 (open)
                              </button>
                              <button className="btn-action" onClick={() => handleUpdateStatus(room.docId, 'hidden')}>
                                非表示 (hidden)
                              </button>
                            </>
                          }
                        />
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* 非表示 (hidden) リスト (アコーディオン) */}
            <div className="accordion">
              <div className="accordion-header" onClick={() => setIsHiddenExpanded(!isHiddenExpanded)}>
                <span>非表示のルーム (hidden) ({hiddenRooms.length}件)</span>
                <svg
                  className={`accordion-icon ${isHiddenExpanded ? 'accordion-icon--open' : ''}`}
                  viewBox="0 0 24 24" width="18" height="18" fill="currentColor"
                >
                  <path d="M16.59 8.59L12 13.17 7.41 8.59 6 10l6 6 6-6z"/>
                </svg>
              </div>

              {isHiddenExpanded && (
                <div className="accordion-content">
                  {hiddenRooms.length === 0 ? (
                    <div className="empty-state">非表示のルームはありません。</div>
                  ) : (
                    <div className="rooms-table-wrapper">
                      <table className="rooms-table">
                        <thead>
                          <tr>
                            <th>タイトル / ルームID</th>
                            <th>ステータス</th>
                            <th>参加ユーザー数</th>
                            <th>最終更新日時</th>
                            <th>操作</th>
                          </tr>
                        </thead>
                        <tbody>
                          {hiddenRooms.map(room => (
                            <RoomRow
                              key={room.docId}
                              room={room}
                              statusBadge={
                                <>
                                  <span className="status-badge status-badge--hidden">非表示</span>
                                  <a {...pageLinkProps(`#${room.docId}?admin=true`, personalUrl(room.docId, { admin: 'true' }))} className="room-link" style={{ marginLeft: '8px', fontSize: 'var(--font-size-xs)' }}>
                                    プレビュー
                                  </a>
                                </>
                              }
                              actions={
                                <button className="btn-action" onClick={() => handleUpdateStatus(room.docId, 'closed')}>
                                  復活させる (closedに戻す)
                                </button>
                              }
                            />
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </div>
      {exportState && (
        <ExportDialog
          nodes={exportState.nodes}
          roomTitle={exportState.title}
          roomUrl={`${window.location.origin}/#${exportState.docId}`}
          isAdmin
          onClose={() => setExportState(null)}
          onLog={({ type, order, format, settings, lines }) => {
            const logSettings = order === 'both' ? settings.doc : settings[order];
            void fetch(`/api/rooms/${exportState.docId}/export-log`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                details: {
                  type: `export-${type}`,
                  order,
                  format,
                  includeAuthor: logSettings.includeAuthor,
                  includeTime: logSettings.includeTime,
                  includeReactions: logSettings.includeReactions,
                  lines,
                },
              }),
            });
          }}
        />
      )}
    </div>
  );
};
