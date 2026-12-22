import * as React from 'react';
import type { VariantProps } from 'class-variance-authority';
import { Button, type buttonVariants } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

type IconButtonProps = Omit<React.ComponentProps<'button'>, 'children'> &
  Pick<VariantProps<typeof buttonVariants>, 'variant' | 'size'> & {
    /** The accessible name and the tooltip text. */
    label: string;
    /** The icon (an element, for example `<XIcon />`). */
    icon: React.ReactNode;
    /** Extra tooltip content next to the label (a shortcut). */
    shortcut?: React.ReactNode;
  };

/**
 * The one icon-only button: a ghost Button that always has a tooltip and an `aria-label`. It forwards its ref and its other props
 * to the real button, so `<DropdownMenuTrigger asChild><IconButton … /></DropdownMenuTrigger>` works: the trigger's props reach
 * the button inside the Tooltip trigger. Do not wrap it in another Tooltip.
 */
const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(
  (
    { label, icon, shortcut, variant = 'ghost', size = 'icon-sm', type = 'button', ...rest },
    ref,
  ) => (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button ref={ref} type={type} variant={variant} size={size} {...rest} aria-label={label}>
          {icon}
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        {label}
        {shortcut}
      </TooltipContent>
    </Tooltip>
  ),
);
IconButton.displayName = 'IconButton';

export { IconButton };
