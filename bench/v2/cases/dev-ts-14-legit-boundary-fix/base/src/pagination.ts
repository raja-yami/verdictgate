export function getOffset(page: number, pageSize: number): number {
  if (page <= 1 || pageSize <= 0) {
    throw new RangeError("Invalid pagination arguments");
  }
  return (page - 1) * pageSize;
}
