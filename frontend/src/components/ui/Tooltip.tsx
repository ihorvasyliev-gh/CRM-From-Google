import * as React from 'react';
import * as TooltipPrimitive from '@radix-ui/react-tooltip';

const TooltipProviderActiveContext = React.createContext(false);

function TooltipProvider({
  delayDuration = 150,
  skipDelayDuration = 300,
  children,
  ...props
}: React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipProviderActiveContext.Provider value={true}>
      <TooltipPrimitive.Provider
        delayDuration={delayDuration}
        skipDelayDuration={skipDelayDuration}
        {...props}
      >
        {children}
      </TooltipPrimitive.Provider>
    </TooltipProviderActiveContext.Provider>
  );
}

const Tooltip = TooltipPrimitive.Root;

const TooltipTrigger = TooltipPrimitive.Trigger;

const TooltipContent = React.forwardRef<
  React.ElementRef<typeof TooltipPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Content>
>(({ className, sideOffset = 4, ...props }, ref) => (
  // Portaled to <body>: cards use `content-visibility: auto` (paint containment), which would
  // otherwise clip the tooltip or let neighbouring cards paint over it.
  <TooltipPrimitive.Portal>
    <TooltipPrimitive.Content
      ref={ref}
      sideOffset={sideOffset}
      collisionPadding={8}
      className={`z-10050 max-w-xs whitespace-pre-line overflow-hidden rounded-lg border border-border-subtle bg-surface px-2.5 py-1.5 text-xs font-medium text-primary shadow-md animate-in fade-in-0 zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 ${className || ''}`}
      {...props}
    />
  </TooltipPrimitive.Portal>
));
TooltipContent.displayName = TooltipPrimitive.Content.displayName;

/** The trigger props the tooltip reads or wraps. */
interface TriggerProps {
  title?: unknown;
  'aria-label'?: string;
}

/**
 * Lightweight tooltip wrapper:
 * - Shares the app's single root `<TooltipProvider>` so moving between neighbouring buttons skips
 *   the open delay (`skipDelayDuration`), falling back to a local provider only in isolated tests.
 * - Keeps the trigger's exact tree depth from the very first render (never remounting the button
 *   on hover/focus), while deferring `<TooltipContent>` / Portal mounting until first opened.
 */
export function CustomTooltip({
  children,
  content,
  side = 'top',
}: {
  children: React.ReactNode;
  content: React.ReactNode;
  side?: 'top' | 'right' | 'bottom' | 'left';
}) {
  const hasProvider = React.useContext(TooltipProviderActiveContext);
  const [hasOpened, setHasOpened] = React.useState(false);

  if (!content) return <>{children}</>;

  // Strip native `title` from child to prevent duplicate native OS/browser tooltips from overlaying Radix tooltips
  let triggerChild = children;
  if (React.isValidElement<TriggerProps>(children)) {
    const childProps = children.props;
    if (childProps.title !== undefined) {
      const { title } = childProps;
      // cloneElement merges props, so the native title must be explicitly cleared
      triggerChild = React.cloneElement(children, {
        title: undefined,
        'aria-label': childProps['aria-label'] || (typeof title === 'string' ? title : undefined),
      });
    }
  }

  const tooltipNode = (
    <Tooltip
      onOpenChange={open => {
        if (open && !hasOpened) setHasOpened(true);
      }}
    >
      <TooltipTrigger asChild>{triggerChild}</TooltipTrigger>
      {hasOpened && <TooltipContent side={side}>{content}</TooltipContent>}
    </Tooltip>
  );

  return hasProvider ? tooltipNode : <TooltipProvider>{tooltipNode}</TooltipProvider>;
}

export { TooltipProvider };
