import React, { useState } from 'react';

interface LogoutDialogProps {
  userName: string;
  onConfirm: (forgetOnDevice: boolean) => void;
  onCancel: () => void;
}

/**
 * ログアウトの確認画面。
 * 共用PCで使う場合に備えて、この端末に記憶している名前・属性も消せるようにする。
 * （消さないと、次にログイン画面を開いた人に前の人の名前が入った状態で表示される）
 */
export const LogoutDialog: React.FC<LogoutDialogProps> = ({ userName, onConfirm, onCancel }) => {
  const [forgetOnDevice, setForgetOnDevice] = useState(false);

  return (
    <div className="user-setup-overlay" role="dialog" aria-modal="true" aria-labelledby="logout-dialog-title" onClick={onCancel}>
      <div className="user-setup-modal user-setup-modal--login" onClick={(e) => e.stopPropagation()}>
        <h2 className="user-login-title" id="logout-dialog-title">ログアウトしますか？</h2>
        <p className="logout-dialog__text">
          「{userName}」さんとしての参加を終えて、ログイン画面に戻ります。書き込んだ内容は消えません。
        </p>
        <label className="logout-dialog__option">
          <input
            type="checkbox"
            checked={forgetOnDevice}
            onChange={(e) => setForgetOnDevice(e.target.checked)}
          />
          <span>この端末に記憶しているニックネーム・属性・年代も消す（共用のPCではおすすめ）</span>
        </label>
        <div className="user-login-actions">
          <button type="button" className="user-login-submit" onClick={() => onConfirm(forgetOnDevice)}>
            ログアウトする
          </button>
          <button type="button" className="user-login-submit logout-dialog__cancel" onClick={onCancel}>
            キャンセル
          </button>
        </div>
      </div>
    </div>
  );
};
