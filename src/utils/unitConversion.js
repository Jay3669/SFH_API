export class UnitConversionError extends Error {
  constructor(message) {
    super(message);
    this.name = "UnitConversionError";
  }
}

export function convertQuantityToStockUnit(quantity, sourceUnit, stockUnit) {
  const sourceRootId = sourceUnit.base_unit_id ?? sourceUnit.id;
  const stockRootId = stockUnit.base_unit_id ?? stockUnit.id;
  if (
    sourceUnit.dimension !== stockUnit.dimension
    || String(sourceRootId) !== String(stockRootId)
  ) {
    throw new UnitConversionError(
      `Unit "${sourceUnit.code}" is not compatible with stock unit "${stockUnit.code}".`,
    );
  }

  const sourceFactor = Number(sourceUnit.factor_to_base);
  const stockFactor = Number(stockUnit.factor_to_base);
  if (!Number.isFinite(sourceFactor) || sourceFactor <= 0 || !Number.isFinite(stockFactor) || stockFactor <= 0) {
    throw new UnitConversionError("The configured unit conversion is invalid.");
  }

  const convertedQuantity = Number(quantity) * sourceFactor / stockFactor;
  if (!Number.isFinite(convertedQuantity) || convertedQuantity < 0.001) {
    throw new UnitConversionError(
      `The converted quantity is below the minimum stock precision of 0.001 ${stockUnit.code}.`,
    );
  }

  return Number(convertedQuantity.toFixed(3));
}
