import { useState } from 'react';
import type { InputHTMLAttributes } from 'react';
import { IconEye, IconEyeOff } from './Icons';

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>;

/** Password field with a show/hide eye toggle. */
export function PasswordInput({ className = 'text', ...rest }: Props) {
  const [visible, setVisible] = useState(false);

  return (
    <div className="password-field">
      <input {...rest} className={className} type={visible ? 'text' : 'password'} />
      <button
        type="button"
        className="password-toggle"
        title={visible ? '隐藏密码' : '显示密码'}
        aria-label={visible ? '隐藏密码' : '显示密码'}
        tabIndex={-1}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setVisible((value) => !value)}
      >
        {visible ? <IconEyeOff size={16} /> : <IconEye size={16} />}
      </button>
    </div>
  );
}