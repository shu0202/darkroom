/** Loading sign, centred on the nearest positioned parent */
export default function Spinner({ label }: { label?: string }): React.JSX.Element {
  return (
    <span className={label ? 'spinner labelled' : 'spinner'} role={label ? 'status' : undefined} aria-hidden={label ? undefined : true}>
      <span className="spinner-ring" />
      {label}
    </span>
  )
}
