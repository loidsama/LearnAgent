import React from 'react';
import { Icon } from './Icon.jsx';

export function Button({ icon, children, className = '', ...props }) {
  return (
    <button className={className} {...props}>
      {icon && <Icon name={icon} />} {children}
    </button>
  );
}
