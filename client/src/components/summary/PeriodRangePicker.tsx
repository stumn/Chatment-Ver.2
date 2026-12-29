import React, { useState } from 'react';
import { shortDate } from './common';

/** 日付の範囲を選ぶ（管理者だけ）。例：12/9〜12/11 の3日間をまとめて集計する。両端の日を含む */
export const PeriodRangePicker: React.FC<{
  /** 記録がある日の一覧（古い順） */
  days: string[];
  period: string;
  onChange: (period: string) => void;
}> = ({ days, period, onChange }) => {
  const isRange = period.includes('..');
  const [initialFrom, initialTo] = isRange ? period.split('..') : [days[0], days[days.length - 1]];
  const [from, setFrom] = useState(days.includes(initialFrom) ? initialFrom : days[0]);
  const [to, setTo] = useState(days.includes(initialTo) ? initialTo : days[days.length - 1]);

  const select = (label: string, value: string, set: (v: string) => void) => (
    <select aria-label={label} value={value} onChange={(e) => set(e.target.value)}>
      {days.map((d) => <option key={d} value={d}>{shortDate(d)}</option>)}
    </select>
  );

  const apply = () => {
    // 前後が逆に選ばれていても、早いほうから遅いほうまでとして扱う
    const [a, b] = from <= to ? [from, to] : [to, from];
    setFrom(a);
    setTo(b);
    onChange(a === b ? a : `${a}..${b}`);
  };

  return (
    <div className={`summary-range ${isRange ? 'is-active' : ''}`} role="group" aria-label="日付の範囲">
      <span>日付の範囲</span>
      {select('最初の日', from, setFrom)}
      <span>〜</span>
      {select('最後の日', to, setTo)}
      <button type="button" onClick={apply}>この範囲で集計</button>
      {isRange && <strong>{period.split('..').map(shortDate).join('〜')} を表示中</strong>}
    </div>
  );
};
