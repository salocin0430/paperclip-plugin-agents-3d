// `import css from './styles.css'` yields the scoped stylesheet text (see scripts/build.mjs).
declare module '*.css' {
  const css: string;
  export default css;
}
