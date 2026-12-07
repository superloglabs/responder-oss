// The sign-up form's outline, shown from the first paint until the form can
// render. public/sign-up-skeleton.js writes the same markup into the page
// before the application script loads; keep the two the same.
export function SignUpSkeleton() {
  return (
    <main aria-busy="true" className="authPage" role="status">
      <span className="srOnly">Loading Superlog…</span>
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
