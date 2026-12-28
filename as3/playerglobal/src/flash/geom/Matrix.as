// From Ruffle (https://github.com/ruffle-rs/ruffle), core/src/avm2/globals/flash/geom/Matrix.as:
// MIT OR Apache-2.0, Copyright (c) 2018-2022 Ruffle LLC and Ruffle contributors.

package flash.geom
{
	public class Matrix
	{
		public var a:Number;

		public var b:Number;

		public var c:Number;

		public var d:Number;

		public var tx:Number;

		public var ty:Number;

		public function Matrix(a:Number = 1, b:Number = 0, c:Number = 0, d:Number = 1, tx:Number = 0, ty:Number = 0)
		{
			this.a = a;
			this.b = b;
			this.c = c;
			this.d = d;
			this.tx = tx;
			this.ty = ty;
		}

		public function clone():Matrix
		{
			return new Matrix(this.a, this.b, this.c, this.d, this.tx, this.ty);
		}

		// The terms in the order Flash adds them, and those of a skew only where
		// either has one, which shows with an infinity (Flash Player 32).
		public function concat(m:Matrix):void
		{
			var a:Number = this.a * m.a;
			var b:Number = 0;
			var c:Number = 0;
			var d:Number = this.d * m.d;
			var tx:Number = this.tx * m.a + m.tx;
			var ty:Number = this.ty * m.d + m.ty;

			if (this.b != 0 || this.c != 0 || m.b != 0 || m.c != 0)
			{
				a += this.b * m.c;
				b = this.a * m.b + this.b * m.d;
				c = this.c * m.a + this.d * m.c;
				d += this.c * m.b;
				tx += this.ty * m.c;
				ty += this.tx * m.b;
			}

			this.a = a;
			this.b = b;
			this.c = c;
			this.d = d;
			this.tx = tx;
			this.ty = ty;
		}

		[API("674")]
		public function copyColumnFrom(column:uint, vector3D:Vector3D):void
		{
			// FP BUG: For some reason these methods are identical
			this.copyRowFrom(column, vector3D);
		}

		[API("674")]
		public function copyColumnTo(column:uint, vector3D:Vector3D):void
		{
			if (column == 0)
			{
				vector3D.x = this.a;
				vector3D.y = this.b;
				vector3D.z = 0;
			}
			else if (column == 1)
			{
				vector3D.x = this.c;
				vector3D.y = this.d;
				vector3D.z = 0;
			}
			else if (column == 2)
			{
				vector3D.x = this.tx;
				vector3D.y = this.ty;
				vector3D.z = 1;
			} // otherwise vector is unchanged
		}

		[API("674")]
		public function copyFrom(sourceMatrix:Matrix):void
		{
			this.a = sourceMatrix.a;
			this.b = sourceMatrix.b;
			this.c = sourceMatrix.c;
			this.d = sourceMatrix.d;
			this.tx = sourceMatrix.tx;
			this.ty = sourceMatrix.ty;
		}

		[API("674")]
		public function copyRowFrom(row:uint, vector3D:Vector3D):void
		{
			if (row == 0)
			{
				this.a = vector3D.x;
				this.c = vector3D.y;
				this.tx = vector3D.z;
			}
			else if (row == 1)
			{
				this.b = vector3D.x;
				this.d = vector3D.y;
				this.ty = vector3D.z;
			} // otherwise matrix is unchanged
		}

		[API("674")]
		public function copyRowTo(row:uint, vector3D:Vector3D):void
		{
			if (row == 0)
			{
				vector3D.x = this.a;
				vector3D.y = this.c;
				vector3D.z = this.tx;
			}
			else if (row == 1)
			{
				vector3D.x = this.b;
				vector3D.y = this.d;
				vector3D.z = this.ty;
			}
			else if (row == 2)
			{
				vector3D.x = 0;
				vector3D.y = 0;
				vector3D.z = 1;
			} // otherwise vector is unchanged
		}

		public function createBox(scaleX:Number, scaleY:Number, rotation:Number = 0, tx:Number = 0, ty:Number = 0):void
		{
			this.identity();
			this.rotate(rotation);
			this.scale(scaleX, scaleY);
			this.translate(tx, ty);
		}

		public function createGradientBox(width:Number, height:Number, rotation:Number = 0, tx:Number = 0, ty:Number = 0):void
		{
			this.createBox(width / 1638.4, height / 1638.4, rotation, tx + width / 2, ty + height / 2);
		}

		public function deltaTransformPoint(point:Point):Point
		{
			return new Point(this.a * point.x + this.c * point.y, this.b * point.x + this.d * point.y);
		}

		public function identity():void
		{
			this.a = 1;
			this.b = 0;
			this.c = 0;
			this.d = 1;
			this.tx = 0;
			this.ty = 0;
		}

		// Without a skew, each axis by its own reciprocal; with one, by that of the
		// determinant, or to the identity where that is 0 (Flash Player 32).
		public function invert():void
		{
			if (this.b == 0 && this.c == 0)
			{
				this.a = 1 / this.a;
				this.b = 0;
				this.c = 0;
				this.d = 1 / this.d;
				this.tx *= -this.a;
				this.ty *= -this.d;
				return;
			}

			const det:Number = this.a * this.d - this.b * this.c;

			if (det == 0)
			{
				this.identity();
				return;
			}

			const by:Number = 1 / det;
			const a:Number = this.d * by;
			const b:Number = -this.b * by;
			const c:Number = -this.c * by;
			const d:Number = this.a * by;
			const tx:Number = -(a * this.tx + c * this.ty);
			const ty:Number = -(b * this.tx + d * this.ty);

			this.a = a;
			this.b = b;
			this.c = c;
			this.d = d;
			this.tx = tx;
			this.ty = ty;
		}

		public function rotate(angle:Number):void
		{
			const sin:Number = Math.sin(angle);
			const cos:Number = Math.cos(angle);

			const a:Number = cos * this.a + (-sin) * this.b;
			const b:Number = sin * this.a + cos * this.b;
			const c:Number = cos * this.c + (-sin) * this.d;
			const d:Number = sin * this.c + cos * this.d;
			const tx:Number = cos * this.tx + (-sin) * this.ty;
			const ty:Number = sin * this.tx + cos * this.ty;

			this.a = a;
			this.b = b;
			this.c = c;
			this.d = d;
			this.tx = tx;
			this.ty = ty;
		}

		public function scale(sx:Number, sy:Number):void
		{
			this.a *= sx;
			this.b *= sy;
			this.c *= sx;
			this.d *= sy;
			this.tx *= sx;
			this.ty *= sy;
		}

		[API("674")]
		public function setTo(aa:Number, ba:Number, ca:Number, da:Number, txa:Number, tya:Number):void
		{
			this.a = aa;
			this.b = ba;
			this.c = ca;
			this.d = da;
			this.tx = txa;
			this.ty = tya;
		}

		public function toString():String
		{
			return "(a=" + this.a + ", b=" + this.b + ", c=" + this.c + ", d=" + this.d + ", tx=" + this.tx + ", ty=" + this.ty + ")";
		}

		public function transformPoint(point:Point):Point
		{
			return new Point(this.a * point.x + this.c * point.y + this.tx, this.b * point.x + this.d * point.y + this.ty);
		}

		public function translate(dx:Number, dy:Number):void
		{
			this.tx += dx;
			this.ty += dy;
		}
	}
}
