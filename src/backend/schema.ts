/** The model JSON Schema, run by the backend before the engine on anything it is about to store. */
import { Ajv2020 } from 'ajv/dist/2020.js'
import modelSchema from '../contract/model.schema.json'

const valid = new Ajv2020({ allErrors: true }).compile(modelSchema)

/** Empty when `model` passes the schema; otherwise one message per problem. */
export function schemaErrors(model: unknown): string[] {
  return valid(model) ? [] : (valid.errors ?? []).map((e) => `${e.instancePath || 'model'} ${e.message ?? 'is not valid'}`)
}
