import React, { useEffect, useState } from 'react';
import { subscribeEditNotice } from '../utils/editNotice';

const DISPLAY_MS = 5000;

/** 同時編集のお知らせを、画面の下に数秒だけ表示する（本人の画面だけ） */
export const EditNoticeToast: React.FC = () => {
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = subscribeEditNotice((next) => {
      setMessage(next);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => setMessage(null), DISPLAY_MS);
    });
    return () => {
      unsubscribe();
      if (timer) clearTimeout(timer);
    };
  }, []);

  if (!message) return null;
  return (
    <div className="edit-notice-toast" role="status" aria-live="polite">
      {message}
    </div>
  );
};
