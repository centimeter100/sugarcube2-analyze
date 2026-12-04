import "estree";

declare module "estree" {
  interface BaseNode {
    /** Absolute start offset in the original source. */
    start: number;
    /** Absolute end offset in the original source. */
    end: number;
  }
}
