# Input Validation Code

#### Always Validate User Input
```typescript
import { z } from 'zod'

// Define validation schema
const CreateUserSchema = z.object({
  email: z.string().email(),
  name: z.string().min(1).max(100),
  age: z.number().int().min(0).max(150)
})

// Validate before processing
export async function createUser(input: unknown) {
  try {
    const validated = CreateUserSchema.parse(input)
    return await db.users.create(validated)
  } catch (error) {
    if (error instanceof z.ZodError) {
      return { success: false, errors: error.issues }
    }
    throw error
  }
}
```

#### File Upload Validation

`file.type` (the Content-Type) and the file name come from the client and are trivially spoofed. Check the
actual bytes on the server, then store under a generated name outside the webroot.

```typescript
import { fileTypeFromBuffer } from 'file-type' // ESM-only package

async function validateFileUpload(file: File) {
  // Size check (5MB max)
  const maxSize = 5 * 1024 * 1024
  if (file.size > maxSize) {
    throw new Error('File too large (max 5MB)')
  }

  // Extension check (client-supplied: a first filter only)
  const allowedExtensions = ['.jpg', '.jpeg', '.png', '.gif']
  const extension = file.name.toLowerCase().match(/\.[^.]+$/)?.[0]
  if (!extension || !allowedExtensions.includes(extension)) {
    throw new Error('Invalid file extension')
  }

  // Content check: detect the type from the file's magic bytes, not file.type
  const allowedTypes = ['image/jpeg', 'image/png', 'image/gif']
  const detected = await fileTypeFromBuffer(new Uint8Array(await file.arrayBuffer()))
  if (!detected || !allowedTypes.includes(detected.mime)) {
    throw new Error('Invalid file type')
  }

  return detected // store as `${crypto.randomUUID()}.${detected.ext}`
}
```
