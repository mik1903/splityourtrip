from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
import random

OUT = Path(__file__).resolve().parents[1] / 'docs' / 'receipt-test-samples'
OUT.mkdir(parents=True, exist_ok=True)
FONT = '/System/Library/Fonts/Supplemental/Arial.ttf'
FONT_BOLD = '/System/Library/Fonts/Supplemental/Arial Bold.ttf'

def font(size, bold=False):
    return ImageFont.truetype(FONT_BOLD if bold else FONT, size)

def wrapped(draw, text, xy, width, f, fill, spacing=14):
    words, lines, line = text.split(), [], ''
    for word in words:
        candidate = (line + ' ' + word).strip()
        if draw.textbbox((0, 0), candidate, font=f)[2] <= width:
            line = candidate
        else:
            lines.append(line); line = word
    if line: lines.append(line)
    x, y = xy
    for line in lines:
        draw.text((x, y), line, font=f, fill=fill)
        y += f.size + spacing
    return y

def new_receipt(name, paper=(255, 255, 255), bg=(235, 237, 241), thermal=False):
    random.seed(2026)
    im = Image.new('RGB', (1080, 1600), bg)
    d = ImageDraw.Draw(im)
    # Slightly uneven receipt edges and subtle shadow make this resemble a phone photo.
    d.rounded_rectangle((120, 45, 960, 1555), radius=12, fill=(195, 197, 198))
    d.rectangle((100, 30, 940, 1540), fill=paper)
    return im, ImageDraw.Draw(im), thermal

def center(d, text, y, f, fill=(30, 35, 42)):
    box = d.textbbox((0, 0), text, font=f)
    d.text(((1080 - (box[2]-box[0]))/2, y), text, font=f, fill=fill)

def line(d, y, fill=(188, 191, 197), x1=155, x2=885, width=2):
    d.line((x1, y, x2, y), fill=fill, width=width)

def row(d, label, value, y, f=None, fill=(45, 49, 55), bold=False):
    f = f or font(34, bold)
    d.text((160, y), label, font=f, fill=fill)
    box=d.textbbox((0,0), value, font=f)
    d.text((875-(box[2]-box[0]), y), value, font=f, fill=fill)

def save(im, name):
    im.save(OUT/name, 'PNG', optimize=True)

# Restaurant receipt: prominent subtotal, tax, and separate paid total.
im,d,_=new_receipt('restaurant')
center(d,'THE COASTAL TABLE',92,font(48,True)); center(d,'Restaurant • Panaji, Goa',154,font(28))
center(d,'GST INVOICE   #CT-20481',205,font(25)); center(d,'26 NOV 2026   20:14',247,font(25)); line(d,295)
row(d,'Seafood thali  x 2','₹ 1,180.00',330); row(d,'Solkadhi  x 2','₹ 240.00',390); row(d,'Dessert','₹ 180.00',450)
line(d,515); row(d,'SUBTOTAL','₹ 1,600.00',545); row(d,'CGST + SGST','₹ 144.00',605); row(d,'Service charge','₹ 80.00',665)
line(d,725,fill=(55,65,78),width=3); row(d,'GRAND TOTAL','₹ 1,824.00',765,font(43,True),bold=True)
center(d,'PAID  •  UPI',850,font(31,True),fill=(22,119,75)); center(d,'Thank you! Visit again',930,font(27));
center(d,'Expected amount: ₹1,824.00',1435,font(27,True),fill=(40,100,60)); save(im,'01_restaurant_receipt_total_1824.png')

# Grocery bill with discount and many numeric distractors.
im,d,_=new_receipt('grocery',paper=(255,254,248))
center(d,'FRESH MART',82,font(50,True)); center(d,'Market Road, Margao • GSTIN 30ABCDE1234F1Z5',147,font(24)); center(d,'TAX INVOICE  FM-881730',194,font(28)); center(d,'26/11/2026  18:42  Counter 04',238,font(25)); line(d,284)
row(d,'Rice 5 kg','₹ 425.00',310); row(d,'Cooking oil 1 L','₹ 168.00',365); row(d,'Tea 500 g','₹ 289.00',420); row(d,'Fruit & vegetables','₹ 376.00',475); row(d,'Snacks','₹ 142.00',530); row(d,'Household items','₹ 310.00',585)
line(d,645); row(d,'Items subtotal','₹ 1,710.00',675); row(d,'Member discount','- ₹ 110.00',730); row(d,'Tax','₹ 24.00',785); line(d,845,fill=(45,50,60),width=3); row(d,'AMOUNT PAID','₹ 1,624.00',885,font(42,True),bold=True)
center(d,'UPI • Transaction 63827190451',970,font(25)); center(d,'Expected amount: ₹1,624.00',1435,font(27,True),fill=(40,100,60)); save(im,'02_grocery_receipt_total_1624.png')

# UPI payment screenshot styled as a mobile confirmation screen.
im=Image.new('RGB',(900,1600),(246,248,251)); d=ImageDraw.Draw(im)
d.rounded_rectangle((70,45,830,1555),radius=52,fill=(255,255,255),outline=(225,229,235),width=3)
d.ellipse((382,170,518,306),fill=(224,246,235)); center(d,'✓',185,font(90,True),fill=(18,140,82)); center(d,'Payment successful',350,font(44,True)); center(d,'Paid to',425,font(26),fill=(110,116,126)); center(d,'GOA BEACH TAXI',470,font(35,True)); center(d,'goabeachtaxi@okaxis',523,font(24),fill=(100,106,116)); center(d,'₹ 780.00',615,font(68,True)); center(d,'26 Nov 2026, 7:32 pm',715,font(25),fill=(100,106,116)); line(d,780,x1=130,x2=770)
row(d,'From','Mihir •••• 4821',825,font(27)); row(d,'UPI Transaction ID','626019483720',885,font(27)); row(d,'Reference number','438271905631',945,font(27));
d.rounded_rectangle((145,1040,755,1125),radius=18,fill=(239,247,243)); center(d,'Payment completed',1062,font(28,True),fill=(20,116,70)); center(d,'Expected amount: ₹780.00',1435,font(27,True),fill=(40,100,60)); save(im,'03_upi_payment_screenshot_total_780.png')

# Faded thermal fuel receipt with decimal total and distractor pump quantities.
im,d,_=new_receipt('fuel',paper=(247,244,224),bg=(225,226,220),thermal=True)
ink=(94,92,79)
center(d,'GOA PETRO STATION',90,font(42,True),ink); center(d,'NH-66, Verna, Goa',148,font(27),ink); center(d,'CASH MEMO  #0091837',202,font(25),ink); center(d,'26-11-2026  16:08  PUMP 07',247,font(24),ink); line(d,295,fill=(180,175,153))
row(d,'Product','PETROL',330,font(29),ink); row(d,'Rate / litre','₹ 101.47',390,font(29),ink); row(d,'Quantity','12.43 L',450,font(29),ink); line(d,515,fill=(180,175,153)); row(d,'Fuel amount','₹ 1,261.28',560,font(31),ink); row(d,'Rounding','- ₹ 0.28',625,font(29),ink); line(d,690,fill=(150,146,128),width=3); row(d,'TOTAL PAID','₹ 1,261.00',735,font(42,True),ink,True); center(d,'CARD PAYMENT APPROVED',825,font(28,True),ink); center(d,'Expected amount: ₹1,261.00',1435,font(27,True),fill=(40,100,60)); save(im,'04_thermal_fuel_receipt_total_1261.png')

# Non-bill negative sample, to ensure scanner doesn't invent an expense.
im=Image.new('RGB',(1080,1600),(229,238,247)); d=ImageDraw.Draw(im)
d.rounded_rectangle((100,130,980,1470),radius=40,fill=(250,252,255),outline=(205,217,230),width=4)
center(d,'WEEKEND IN GOA',260,font(56,True),fill=(39,76,120)); center(d,'A few snapshots from the trip',360,font(32),fill=(94,108,124))
d.ellipse((230,510,850,1130),fill=(117,190,218)); d.ellipse((300,600,780,980),fill=(255,214,132)); d.polygon([(100,1120),(360,830),(550,1120)],fill=(67,142,124)); d.polygon([(440,1130),(730,740),(980,1130)],fill=(78,128,117)); center(d,'No bill • no payment • no amount',1270,font(30,True),fill=(57,83,109)); save(im,'05_negative_control_not_a_bill.png')

print(f'Created samples in: {OUT}')
for path in sorted(OUT.glob('*.png')):
    print(path.name, path.stat().st_size)
