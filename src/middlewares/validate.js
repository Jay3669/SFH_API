import { HTTP_STATUS } from "../config/httpStatus.js";
import { failure } from "../utils/response.js";

export function validate(schema, source = "body") {
  return (req, res, next) => {
    const parsed = schema.safeParse(req[source]);
    if (!parsed.success) {
      return failure(res, HTTP_STATUS.BAD_REQUEST, "Validation failed.", parsed.error.flatten());
    }
    if (source === "query") {
      res.locals.validatedQuery = parsed.data;
    } else {
      req[source] = parsed.data;
    }
    return next();
  };
}
