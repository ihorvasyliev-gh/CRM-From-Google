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

/** The events the tooltip listens to on its trigger; Radix decides what each of them does. */
const TRIGGER_EVENTS = ['onPointerMove', 'onPointerLeave', 'onPointerDown', 'onFocus', 'onBlur', 'onClick'] as const;
type TriggerEvent = (typeof TRIGGER_EVENTS)[number];
type TriggerHandler = (event: React.SyntheticEvent) => void;
type TriggerHandlers = Partial<Record<TriggerEvent, TriggerHandler>>;

/** The first of these on a trigger builds its tooltip; the others mean nothing before that. */
const ARMING_EVENTS: ReadonlySet<TriggerEvent> = new Set(['onPointerMove', 'onPointerDown', 'onFocus']);

/** The trigger props the tooltip reads or wraps. */
interface TriggerProps extends TriggerHandlers {
  title?: unknown;
  'aria-label'?: string;
  'aria-describedby'?: string;
}

/** Carries the trigger's events to Radix, and keeps the ones that came before Radix was mounted. */
class TriggerLink {
  private handlers: TriggerHandlers | null = null;
  private missed: Array<[TriggerEvent, React.SyntheticEvent]> = [];

  connect = (handlers: TriggerHandlers | null) => {
    this.handlers = handlers;
    if (!handlers) return;
    const missed = this.missed;
    this.missed = [];
    for (const [name, event] of missed) handlers[name]?.(event);
  };

  /** False when the event means nothing yet: the tooltip was never needed and still isn't */
  send(name: TriggerEvent, event: React.SyntheticEvent): boolean {
    if (this.handlers) {
      this.handlers[name]?.(event);
      return true;
    }
    if (!ARMING_EVENTS.has(name) && this.missed.length === 0) return false;
    this.missed.push([name, event]);
    return true;
  }
}

/**
 * Stands in for the trigger inside Radix: hands it the real element (to place the tooltip by) and
 * hands back the handlers Radix would have put on that element. Renders nothing itself.
 */
const TriggerProxy = React.forwardRef<
  HTMLElement,
  TriggerHandlers & { element: HTMLElement; link: TriggerLink }
>(({ element, link, ...handlers }, ref) => {
  React.useImperativeHandle(ref, () => element, [element]);
  React.useLayoutEffect(() => {
    link.connect(handlers);
  });
  React.useLayoutEffect(() => () => link.connect(null), [link]);
  return null;
});
TriggerProxy.displayName = 'TooltipTriggerProxy';

/**
 * Lightweight tooltip wrapper:
 * - Shares the app's single root `<TooltipProvider>` so moving between neighbouring buttons skips
 *   the open delay (`skipDelayDuration`), falling back to a local provider only in isolated tests.
 * - Costs next to nothing until it is needed: a board shows hundreds of these at once and Radix is
 *   about a dozen components for each, so they are built when the pointer or the focus first
 *   reaches the trigger, next to it. The trigger itself keeps its place in the tree and is never
 *   remounted.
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
  const contentId = React.useId();
  // The trigger's element, from the first time the pointer or the focus reaches it
  const [element, setElement] = React.useState<HTMLElement | null>(null);
  const [open, setOpen] = React.useState(false);
  const [hasOpened, setHasOpened] = React.useState(false);
  const [link] = React.useState(() => new TriggerLink());

  if (!content || !React.isValidElement<TriggerProps>(children)) return <>{children}</>;

  const childProps = children.props;
  const triggerProps: TriggerProps & { 'data-state': string } = { 'data-state': open ? 'open' : 'closed' };
  for (const name of TRIGGER_EVENTS) {
    const own = childProps[name];
    triggerProps[name] = event => {
      const trigger = event.currentTarget as HTMLElement;
      own?.(event);
      if (link.send(name, event) && trigger !== element) setElement(trigger);
    };
  }
  if (open) {
    triggerProps['aria-describedby'] = [childProps['aria-describedby'], contentId].filter(Boolean).join(' ');
  }
  // Strip native `title` from child to prevent duplicate native OS/browser tooltips from overlaying Radix tooltips
  if (childProps.title !== undefined) {
    const { title } = childProps;
    // cloneElement merges props, so the native title must be explicitly cleared
    triggerProps.title = undefined;
    triggerProps['aria-label'] = childProps['aria-label'] || (typeof title === 'string' ? title : undefined);
  }

  const tooltipNode = element && (
    <Tooltip
      open={open}
      onOpenChange={next => {
        setOpen(next);
        if (next) setHasOpened(true);
      }}
    >
      <TooltipTrigger asChild>
        <TriggerProxy element={element} link={link} />
      </TooltipTrigger>
      {hasOpened && <TooltipContent id={contentId} side={side}>{content}</TooltipContent>}
    </Tooltip>
  );

  return (
    <>
      {React.cloneElement(children, triggerProps)}
      {tooltipNode && (hasProvider ? tooltipNode : <TooltipProvider>{tooltipNode}</TooltipProvider>)}
    </>
  );
}

export { TooltipProvider };
