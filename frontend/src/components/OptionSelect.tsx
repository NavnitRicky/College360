// Dropdown with an "Other" free-text fallback: users pick from common
// options instead of typing, but any saved/custom value is preserved
// (shown in the Other input) and still saved as plain text.
import { useState } from 'react'
import { Input, Select } from './ui/input'

export function OptionSelect({
  id,
  value,
  onChange,
  options,
  placeholder = 'Select',
  allowOther = true,
  ariaLabel,
}: {
  id?: string
  value: string
  onChange: (value: string) => void
  options: string[]
  placeholder?: string
  allowOther?: boolean
  ariaLabel?: string
}) {
  const isCustom = value !== '' && !options.includes(value)
  const [otherMode, setOtherMode] = useState(false)
  const showOther = allowOther && (otherMode || isCustom)
  return (
    <>
      <Select
        id={id}
        aria-label={ariaLabel}
        value={showOther ? '__other__' : value}
        onChange={(e) => {
          if (e.target.value === '__other__') {
            setOtherMode(true)
            if (!isCustom) onChange('')
          } else {
            setOtherMode(false)
            onChange(e.target.value)
          }
        }}
      >
        <option value="">{placeholder}</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
        {allowOther && <option value="__other__">Other</option>}
      </Select>
      {showOther && (
        <Input
          className="mt-2"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="Please specify"
          aria-label={ariaLabel ? `${ariaLabel} (other)` : 'Other value'}
        />
      )}
    </>
  )
}
