import path from 'path'

const RS7_ROOT = 'C:\\claude\\rs7'

//----------------------------------------------------------------------------------
//  schemaFilePath — resolves scripts/schema.sql for a project by its connection key
//  Convention: every project stores its schema at scripts/schema.sql
//----------------------------------------------------------------------------------
export function schemaFilePath(projectKey: string): string {
  const result = path.join(RS7_ROOT, projectKey, 'scripts', 'schema.sql')
  return result
}
