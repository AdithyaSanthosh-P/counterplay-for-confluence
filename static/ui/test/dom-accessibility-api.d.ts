// Ships with @testing-library/dom; its typings are not reachable through its package exports under this tsconfig.
declare module 'dom-accessibility-api' {
  export function computeAccessibleName(el: Element): string
}
