using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace App.Api.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class DirectGroups : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropCheckConstraint(
                name: "CK_DirectConversations_Pair",
                table: "DirectConversations");

            migrationBuilder.AlterColumn<Guid>(
                name: "UpperUserId",
                table: "DirectConversations",
                type: "uuid",
                nullable: true,
                oldClrType: typeof(Guid),
                oldType: "uuid");

            migrationBuilder.AlterColumn<Guid>(
                name: "LowerUserId",
                table: "DirectConversations",
                type: "uuid",
                nullable: true,
                oldClrType: typeof(Guid),
                oldType: "uuid");

            migrationBuilder.AddColumn<string>(
                name: "GroupName",
                table: "DirectConversations",
                type: "character varying(80)",
                maxLength: 80,
                nullable: true);

            migrationBuilder.AddColumn<Guid>(
                name: "GroupOwnerId",
                table: "DirectConversations",
                type: "uuid",
                nullable: true);

            migrationBuilder.CreateTable(
                name: "DirectGroupMember",
                columns: table => new
                {
                    ConversationId = table.Column<Guid>(type: "uuid", nullable: false),
                    UserId = table.Column<Guid>(type: "uuid", nullable: false),
                    JoinedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_DirectGroupMember", x => new { x.ConversationId, x.UserId });
                    table.ForeignKey(
                        name: "FK_DirectGroupMember_AspNetUsers_UserId",
                        column: x => x.UserId,
                        principalTable: "AspNetUsers",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_DirectGroupMember_DirectConversations_ConversationId",
                        column: x => x.ConversationId,
                        principalTable: "DirectConversations",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "IX_DirectConversations_GroupOwnerId",
                table: "DirectConversations",
                column: "GroupOwnerId");

            migrationBuilder.AddCheckConstraint(
                name: "CK_DirectConversations_Pair",
                table: "DirectConversations",
                sql: "\"Sequence\" >= 0 AND (\n    (\"GroupName\" IS NULL AND \"GroupOwnerId\" IS NULL AND \"LowerUserId\" IS NOT NULL AND \"UpperUserId\" IS NOT NULL AND \"LowerUserId\" < \"UpperUserId\")\n    OR (\"GroupName\" IS NOT NULL AND \"GroupOwnerId\" IS NOT NULL AND \"LowerUserId\" IS NULL AND \"UpperUserId\" IS NULL))");

            migrationBuilder.CreateIndex(
                name: "IX_DirectGroupMember_UserId",
                table: "DirectGroupMember",
                column: "UserId");

            migrationBuilder.AddForeignKey(
                name: "FK_DirectConversations_AspNetUsers_GroupOwnerId",
                table: "DirectConversations",
                column: "GroupOwnerId",
                principalTable: "AspNetUsers",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "FK_DirectConversations_AspNetUsers_GroupOwnerId",
                table: "DirectConversations");

            migrationBuilder.DropTable(
                name: "DirectGroupMember");

            migrationBuilder.DropIndex(
                name: "IX_DirectConversations_GroupOwnerId",
                table: "DirectConversations");

            migrationBuilder.DropCheckConstraint(
                name: "CK_DirectConversations_Pair",
                table: "DirectConversations");

            migrationBuilder.DropColumn(
                name: "GroupName",
                table: "DirectConversations");

            migrationBuilder.DropColumn(
                name: "GroupOwnerId",
                table: "DirectConversations");

            migrationBuilder.AlterColumn<Guid>(
                name: "UpperUserId",
                table: "DirectConversations",
                type: "uuid",
                nullable: false,
                defaultValue: new Guid("00000000-0000-0000-0000-000000000000"),
                oldClrType: typeof(Guid),
                oldType: "uuid",
                oldNullable: true);

            migrationBuilder.AlterColumn<Guid>(
                name: "LowerUserId",
                table: "DirectConversations",
                type: "uuid",
                nullable: false,
                defaultValue: new Guid("00000000-0000-0000-0000-000000000000"),
                oldClrType: typeof(Guid),
                oldType: "uuid",
                oldNullable: true);

            migrationBuilder.AddCheckConstraint(
                name: "CK_DirectConversations_Pair",
                table: "DirectConversations",
                sql: "\"LowerUserId\" < \"UpperUserId\" AND \"Sequence\" >= 0");
        }
    }
}
