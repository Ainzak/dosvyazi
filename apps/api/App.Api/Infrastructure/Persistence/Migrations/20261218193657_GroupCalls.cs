using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace App.Api.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class GroupCalls : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_DirectCalls_ConversationId",
                table: "DirectCalls");

            migrationBuilder.AlterColumn<Guid>(
                name: "RecipientId",
                table: "DirectCalls",
                type: "uuid",
                nullable: true,
                oldClrType: typeof(Guid),
                oldType: "uuid");

            migrationBuilder.AddColumn<Guid[]>(
                name: "Dismissed",
                table: "DirectCalls",
                type: "uuid[]",
                nullable: false,
                defaultValueSql: "ARRAY[]::uuid[]");

            migrationBuilder.CreateIndex(
                name: "IX_DirectCalls_ConversationId",
                table: "DirectCalls",
                column: "ConversationId",
                unique: true,
                filter: "\"RecipientId\" IS NULL AND \"Status\" <> 'Ended'");

            migrationBuilder.CreateIndex(
                name: "IX_DirectCalls_RecipientId_CreatedAt",
                table: "DirectCalls",
                columns: new[] { "RecipientId", "CreatedAt" },
                filter: "\"EndReason\" = 'Missed'");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_DirectCalls_ConversationId",
                table: "DirectCalls");

            migrationBuilder.DropIndex(
                name: "IX_DirectCalls_RecipientId_CreatedAt",
                table: "DirectCalls");

            migrationBuilder.DropColumn(
                name: "Dismissed",
                table: "DirectCalls");

            migrationBuilder.AlterColumn<Guid>(
                name: "RecipientId",
                table: "DirectCalls",
                type: "uuid",
                nullable: false,
                defaultValue: new Guid("00000000-0000-0000-0000-000000000000"),
                oldClrType: typeof(Guid),
                oldType: "uuid",
                oldNullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_DirectCalls_ConversationId",
                table: "DirectCalls",
                column: "ConversationId");
        }
    }
}
