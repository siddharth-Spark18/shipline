import { useTheme } from 'next-themes';
import { Toaster as Sonner, type ToasterProps } from 'sonner';
import {
  CircleCheckIcon,
  InfoIcon,
  TriangleAlertIcon,
  OctagonXIcon,
  Loader2Icon,
} from 'lucide-react';

/**
 * Toasts in the app's own colours: the card surface and border of the current palette and theme, with a coloured
 * stripe and icon for the kind (success, info, warning, error). Bottom right, lifted clear of the composer and the
 * review panel's approval bar so a toast never hides an answer button.
 */
const Toaster = ({ ...props }: ToasterProps) => {
  const { resolvedTheme } = useTheme();

  return (
    <Sonner
      theme={(resolvedTheme === 'dark' ? 'dark' : 'light') as ToasterProps['theme']}
      position="bottom-right"
      offset={{ bottom: 112, right: 16 }}
      mobileOffset={{ bottom: 128, right: 12, left: 12 }}
      className="toaster group"
      icons={{
        success: <CircleCheckIcon className="size-4" />,
        info: <InfoIcon className="size-4" />,
        warning: <TriangleAlertIcon className="size-4" />,
        error: <OctagonXIcon className="size-4" />,
        loading: <Loader2Icon className="size-4 animate-spin" />,
      }}
      style={
        {
          '--normal-bg': 'var(--card)',
          '--normal-text': 'var(--card-foreground)',
          '--normal-border': 'var(--border)',
          '--border-radius': 'var(--radius)',
        } as React.CSSProperties
      }
      toastOptions={{
        classNames: {
          toast:
            'cn-toast !bg-card !text-card-foreground !border !border-border border-l-4 shadow-lg font-sans',
          title: '!text-sm !font-medium',
          description: '!text-muted-foreground !text-sm line-clamp-3 break-words',
          success: '!border-l-primary [&_[data-icon]]:text-primary',
          info: '!border-l-primary [&_[data-icon]]:text-primary',
          warning: '!border-l-notice-reminder [&_[data-icon]]:text-notice-reminder',
          error: '!border-l-destructive [&_[data-icon]]:text-destructive',
          actionButton:
            '!bg-primary !text-primary-foreground !rounded-md !h-7 !px-2.5 !text-xs !font-medium',
          cancelButton:
            '!bg-transparent !text-foreground !border !border-border !rounded-md !h-7 !px-2.5 !text-xs !font-medium',
        },
      }}
      {...props}
    />
  );
};

export { Toaster };
