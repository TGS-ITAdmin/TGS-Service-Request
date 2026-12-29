// All icons in the app are Bootstrap Icons (https://icons.getbootstrap.com), bundled with the app.
// <Bi name="trash" /> renders the icon; the Icon* components below keep the old names and sizes.
export function Bi({ name, size, width, className = '', style, title, ...rest }) {
  const px = size ?? width ?? 14
  return <i className={`bi bi-${name} ${className}`} style={{ fontSize: px, lineHeight: 1, verticalAlign: '-0.125em', ...style }} title={title} aria-hidden={title ? undefined : 'true'} {...(rest['data-testid'] ? { 'data-testid': rest['data-testid'] } : {})} />
}
const make = (name) => (p = {}) => <Bi name={name} width={p.width} height={p.height} className={p.className} style={p.style} title={p.title} />

export const IconCheck = make('check-lg')
export const IconClip = make('paperclip')
export const IconComment = make('chat-left-text')
export const IconSubtask = make('arrow-return-right')
export const IconPlus = make('plus-lg')
export const IconClose = make('x-lg')
export const IconDownload = make('download')
export const IconFile = make('file-earmark')
export const IconList = make('list-ul')
export const IconBoard = make('kanban')
export const IconFilter = make('funnel')
export const IconLink = make('link-45deg')
export const IconExpand = make('arrows-fullscreen')
export const IconCollapse = make('fullscreen-exit')
export const IconTrash = make('trash')
export const IconCheckSmall = make('check-lg')

// Purely visual circle (use inside other buttons). done => filled green with check.
export function CircleIcon({ done, size = 18 }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex flex-shrink-0 rounded-full border items-center justify-center transition-colors ${
        done ? 'bg-green-500 border-green-500 text-white' : 'border-gray-400 text-transparent'
      }`}
      style={{ width: size, height: size }}
    >
      <IconCheck width={size - 6} height={size - 6} style={{ WebkitTextStroke: '1px' }} />
    </span>
  )
}

// Asana-style clickable completion circle.
export function CompleteCircle({ done, onClick, disabled, size = 18, title }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={done ? 'Mark incomplete' : 'Mark complete'}
      disabled={disabled}
      onClick={onClick}
      className={`flex-shrink-0 rounded-full border flex items-center justify-center transition-colors ${
        done ? 'bg-green-500 border-green-500 text-white' : 'border-gray-400 text-transparent hover:border-green-500 hover:text-green-500'
      } ${disabled ? 'cursor-default' : 'cursor-pointer'}`}
      style={{ width: size, height: size }}
    >
      <IconCheck width={size - 6} height={size - 6} style={{ WebkitTextStroke: '1px' }} />
    </button>
  )
}
