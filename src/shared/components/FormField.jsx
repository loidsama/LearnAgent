import React from 'react';

export function FormField({ label, children, hint }) {
  const fieldId = React.useId();
  return (
    <div className="field">
      <label htmlFor={fieldId}>{label}</label>
      {React.cloneElement(children, { id: fieldId })}
      {hint && <small>{hint}</small>}
    </div>
  );
}
