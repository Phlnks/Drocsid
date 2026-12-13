import { useState, useEffect } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useEscapeKey } from '../../lib/useEscapeKey';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (value: string) => void;
  title: string;
  description?: string;
  inputLabel: string;
  placeholder?: string;
  defaultValue?: string;
  inputType?: 'text' | 'password';
  submitText?: string;
  cancelText?: string;
  maxLength?: number;
  allowEmpty?: boolean;
}

export default function PromptModal({ 
  isOpen, 
  onClose, 
  onSubmit, 
  title, 
  description, 
  inputLabel, 
  placeholder, 
  defaultValue = '',
  inputType = 'text',
  submitText = 'Create',
  cancelText,
  maxLength,
  allowEmpty = false,
}: Props) {
  const { t } = useTranslation();
  const [value, setValue] = useState(defaultValue);

  useEffect(() => {
    if (isOpen) setValue(defaultValue);
  }, [isOpen, defaultValue]);

  useEscapeKey(isOpen, onClose, 80);

  if (!isOpen) return null;

  const handleSubmit = (e: any) => {
    e.preventDefault();
    const trimmed = value.trim();
    if (allowEmpty || trimmed) {
      onSubmit(maxLength ? trimmed.slice(0, maxLength) : trimmed);
      onClose();
    }
  };

  const remaining = typeof maxLength === 'number' ? Math.max(0, maxLength - value.length) : null;

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[90] p-4">
      <div className="bg-zinc-800 rounded-xl w-full max-w-md p-6 shadow-xl border border-zinc-700">
        <div className="flex justify-between items-center mb-4">
          <h2 className="text-xl font-bold text-zinc-100">{title}</h2>
          <button type="button" onClick={onClose} className="text-zinc-400 hover:text-zinc-100">
            <X className="w-5 h-5" />
          </button>
        </div>
        {description && <p className="text-zinc-400 text-sm mb-4">{description}</p>}
        <form onSubmit={handleSubmit}>
          <div className="mb-4">
            <div className="flex items-center justify-between mb-2">
              <label className="block text-xs font-bold text-zinc-300 uppercase">
                {inputLabel}
              </label>
              {remaining !== null && (
                <span
                  className={`text-[11px] font-mono tabular-nums ${
                    remaining === 0
                      ? 'text-red-400 font-semibold'
                      : remaining <= 5
                      ? 'text-amber-400 font-medium'
                      : 'text-zinc-400'
                  }`}
                >
                  {remaining}
                </span>
              )}
            </div>
            <input
              type={inputType}
              value={value}
              maxLength={maxLength}
              onChange={(e) =>
                setValue(maxLength ? e.target.value.slice(0, maxLength) : e.target.value)
              }
              className="w-full bg-zinc-900 border border-zinc-950 rounded p-2 text-zinc-100 focus:outline-none focus:border-indigo-500"
              placeholder={placeholder}
              autoFocus
            />
          </div>
          <div className="flex justify-end gap-3 mt-6">
            <button type="button" onClick={onClose} className="px-4 py-2 text-zinc-300 hover:underline">
              {cancelText || t('common.cancel', 'Annuler')}
            </button>
            <button
              type="submit"
              disabled={!allowEmpty && !value.trim()}
              className="bg-indigo-500 hover:bg-indigo-600 text-white px-4 py-2 rounded font-medium disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {submitText}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
