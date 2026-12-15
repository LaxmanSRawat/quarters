export function Empty(props: { img: string; title: string; body: string; action?: { href: string; label: string }; note?: string; children?: React.ReactNode }) {
  return (
    <section className="q-empty">
      <img src={props.img} alt="" width="120" height="120" />
      <h1>{props.title}</h1>
      <p>{props.body}</p>
      {props.action && (
        <a className="q-btn q-btn--primary" href={props.action.href}>
          {props.action.label}
        </a>
      )}
      {props.children}
      {props.note && <p className="q-empty__note">{props.note}</p>}
    </section>
  );
}
