import * as React from 'react';
import { cn } from './utils.js';

export interface LabelProps extends React.LabelHTMLAttributes<HTMLLabelElement> {
  required?: boolean;
}

export const Label = React.forwardRef<HTMLLabelElement, LabelProps>(
  ({ className, children, required, ...props }, ref) => {
    return (
      <label
        ref={ref}
        className={cn(
          'text-sm font-medium leading-none text-foreground peer-disabled:cursor-not-allowed peer-disabled:opacity-70 flex items-center gap-1 mb-1.5',
          className
        )}
        {...props}
      >
        {children}
        {required && <span className="text-destructive font-bold">*</span>}
      </label>
    );
  }
);
Label.displayName = 'Label';
