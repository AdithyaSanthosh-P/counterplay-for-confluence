/**
 * The review macro as an ADF node, for the page the sample creates (spike T-013). Shape from the official
 * forge-q-and-a-creator sample (research.md section 4): the extension key is app/environment/static/module.
 * MACRO_KEY and MACRO_TITLE must match the macro module in manifest.yml.
 */
import type { AdfNode } from '../../shared/anchor'

export const MACRO_KEY = 'counterplay-review'
export const MACRO_TITLE = 'Counterplay review'

export function reviewMacroNode(appId: string, environmentId: string, localId: string): AdfNode {
  const extensionKey = `${appId}/${environmentId}/static/${MACRO_KEY}`
  return {
    type: 'extension',
    attrs: {
      layout: 'default',
      extensionType: 'com.atlassian.ecosystem',
      extensionKey,
      text: MACRO_TITLE,
      parameters: { localId, extensionId: `ari:cloud:ecosystem::extension/${extensionKey}`, extensionTitle: MACRO_TITLE },
      localId,
    },
  }
}
