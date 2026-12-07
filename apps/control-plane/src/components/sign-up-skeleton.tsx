// The sign-up form's outline, shown until the form can render. The build
// prerenders /telemetry/start with it, so it is there from the first paint.
export function SignUpSkeleton() {
  return (
    <main className="authPage">
      <span aria-busy="true" className="srOnly" role="status">Loading Superlog…</span>
      <section aria-hidden="true" className="authCard signUpSkeleton">
        <div className="authBrand">
          <img alt="" draggable={false} src="/superlog-mark.svg" />
        </div>
        <span className="dsSkeleton signUpSkeleton__title" />
        <span className="dsSkeleton signUpSkeleton__subtitle" />
        <span className="dsSkeleton signUpSkeleton__button" />
        <span className="dsSkeleton signUpSkeleton__button" />
        <span className="signUpSkeleton__divider" />
        <span className="dsSkeleton signUpSkeleton__label" />
        <span className="dsSkeleton signUpSkeleton__input" />
        <span className="dsSkeleton signUpSkeleton__label" />
        <span className="dsSkeleton signUpSkeleton__input" />
        <span className="dsSkeleton signUpSkeleton__label" />
        <span className="dsSkeleton signUpSkeleton__input" />
        <span className="dsSkeleton signUpSkeleton__submit" />
        <span className="dsSkeleton signUpSkeleton__terms" />
        <span className="dsSkeleton signUpSkeleton__terms" />
      </section>
    </main>
  );
}
